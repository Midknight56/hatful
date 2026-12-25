const { expect } = require('chai');
const { ethers } = require('hardhat');
const path = require('node:path');
const { setup, accept } = require('./helpers.cjs');

const file = (name) => path.join(__dirname, '..', 'web', 'pass', name);
const FILES = { wasm: file('semaphore-16.wasm'), zkey: file('semaphore-16.zkey') };

describe("the giver's pass: I gave, without saying which gift", () => {
  let s;
  before(async () => {
    const lib = await import('../count/passes.mjs');
    const snarkjs = require('snarkjs');
    const round = await setup();
    const verifier = await (await ethers.getContractFactory('SemaphoreVerifier')).deploy();
    const pass = await (await ethers.getContractFactory('GiverPass')).deploy(round.hat.target, verifier.target);
    // Five gifts to cause 1. Three of them carry a mark in the sealed note.
    const givers = [1, 2, 3].map((i) => lib.newPass('0x' + String(i).repeat(64)));
    const gifts = [{ note: givers[0].note }, { note: '' }, { note: givers[1].note }, { note: 'good luck' }, { note: givers[2].note }];
    const marks = lib.marksOf(gifts);
    await accept(round.hat, round.poster, 1, 100, 5000n, 5, ethers.ZeroHash, lib.passRoot(marks));
    const prove = (giver, holder, causeId = 1, list = marks) => lib.provePass({
      prover: snarkjs, files: FILES, secret: giver.secret, marks: list, chainId: 31337, round: round.hat.target, causeId, holder,
    });
    s = { ...round, lib, verifier, pass, givers, marks, prove };
  });
  after(async () => { await globalThis.curve_bn128?.terminate(); });

  const claim = (who, p) => s.pass.connect(who).claim(p.causeId, p.holder, p.depth, p.root, p.mark, p.points);

  it('gives a pass for a true proof, and anyone may hand it in', async () => {
    const [,,,,,,, , friend, holder] = await ethers.getSigners();
    const p = await s.prove(s.givers[1], holder.address);
    const tx = claim(friend, p);
    await expect(tx).to.emit(s.pass, 'PassGiven').withArgs(1, holder.address, 1, p.mark);
    expect(await s.pass.hasPass(1, holder.address)).to.equal(true);
    expect(await s.pass.balanceOf(holder.address)).to.equal(1);
    const sizes = [(await s.verifier.deploymentTransaction().wait()).gasUsed, (await s.pass.deploymentTransaction().wait()).gasUsed, (await (await tx).wait()).gasUsed];
    console.log(`        gas: proof checker ${sizes[0]}, pass contract ${sizes[1]}, one pass ${sizes[2]}`);
    // The mark of the proof is not the mark in the note, so the pass does not point at a gift.
    expect(s.marks).to.not.include(p.mark);
    // The same gift cannot give a second pass, not even to another address.
    await expect(claim(friend, await s.prove(s.givers[1], friend.address))).to.be.revertedWith('this gift already gave a pass');
    await expect(claim(friend, await s.prove(s.givers[0], holder.address))).to.be.revertedWith('this address already holds a pass for this cause');
  });

  it('refuses a stolen proof, another cause, a list nobody accepted, and a wrong number', async () => {
    const [, , , , , , , thief, , , honest] = await ethers.getSigners();
    const p = await s.prove(s.givers[2], honest.address);
    await expect(claim(thief, { ...p, holder: thief.address })).to.be.revertedWith('the proof is not right');
    await expect(claim(thief, { ...p, mark: p.mark + 1n })).to.be.revertedWith('the proof is not right');
    await expect(claim(thief, { ...p, causeId: 2 })).to.be.revertedWith('no accepted count has these passes');
    // Someone who never gave writes a list with a mark of their own. No count has that list.
    const liar = s.lib.newPass('0x' + '9'.repeat(64));
    const fake = await s.prove(liar, thief.address, 1, [...s.marks, liar.mark]);
    await expect(claim(thief, fake)).to.be.revertedWith('no accepted count has these passes');
    // The same list was accepted for cause 2 as well. A proof for cause 1 still does not fit there.
    await accept(s.hat, s.poster, 2, 100, 5000n, 3, ethers.ZeroHash, s.lib.passRoot(s.marks));
    await expect(claim(thief, { ...p, causeId: 2 })).to.be.revertedWith('the proof is not right');
    await claim(thief, p);
    expect(await s.pass.hasPass(1, honest.address)).to.equal(true);
  });

  it('cannot be moved or sold, and shows its own picture', async () => {
    const holder = await ethers.getSigner(await s.pass.ownerOf(1));
    const [other] = await ethers.getSigners();
    await expect(s.pass.connect(holder).transferFrom(holder.address, other.address, 1)).to.be.revertedWith("a giver's pass cannot move");
    expect(await s.pass.locked(1)).to.equal(true);
    expect(await s.pass.supportsInterface('0xb45a3c0e')).to.equal(true);
    const card = JSON.parse(Buffer.from((await s.pass.tokenURI(1)).split(',')[1], 'base64').toString());
    expect(card.name).to.equal("Hatful giver's pass 1");
    expect(Buffer.from(card.image.split(',')[1], 'base64').toString()).to.match(/^<svg .*I gave\. Not named\..*Cause 1<\/text><\/svg>$/);
  });

  it('reads only a clean mark from a sealed note', () => {
    const { markIn, newPass, passRoot } = s.lib;
    const one = newPass();
    expect(markIn(one.note)).to.equal(one.mark);
    for (const words of ['', null, 'hatful gift', one.note + ' ', one.note.toUpperCase(), 'hatful gift ' + 'f'.repeat(64), 'hatful gift ' + '0'.repeat(64)]) expect(markIn(words)).to.equal(null);
    expect(passRoot([])).to.equal(ethers.ZeroHash);
  });
});
