//! Money that moves. A cause gets two gifts, spends the first one, gets change back, pays a part to
//! itself and gives a part to another cause. The count must be the same in one read, in several
//! reads, and when helpers look for the notes first.
use hatful_counter::{Counter, Scan};
use orchard::keys::{FullViewingKey, Scope, SpendingKey};
use orchard::note::Nullifier;
use orchard::note_encryption::{testing::fake_compact_action, CompactAction, OrchardDomain};
use orchard::value::NoteValue;
use orchard::{Address, Note};
use rand::{rngs::StdRng, Rng, SeedableRng};
use zcash_address::unified::{Encoding, Fvk, Revision, Ufvk, Uitem};
use zcash_note_encryption::ShieldedOutput;
use zcash_protocol::consensus::NetworkType;

struct Cause {
    full: FullViewingKey,
    text: String,
}

fn cause(seed: u8) -> Cause {
    let full = FullViewingKey::from(&SpendingKey::from_bytes([seed; 32]).unwrap());
    let text = Ufvk::try_from_items(Revision::R0, vec![Uitem::Data(Fvk::Orchard(full.to_bytes()))]).unwrap().encode(&NetworkType::Test);
    Cause { full, text }
}

impl Cause {
    fn address(&self, scope: Scope) -> Address {
        self.full.address_at(0u32, scope)
    }
}

// ---- compact blocks, as a light server writes them ----

fn number(mut n: u64) -> Vec<u8> {
    let mut out = Vec::new();
    while n > 127 {
        out.push(n as u8 | 128);
        n >>= 7;
    }
    out.push(n as u8);
    out
}
fn int(id: u64, n: u64) -> Vec<u8> {
    [number(id << 3), number(n)].concat()
}
fn field(id: u64, body: &[u8]) -> Vec<u8> {
    [number(id << 3 | 2), number(body.len() as u64), body.to_vec()].concat()
}
fn tx(id: u8, actions: &[CompactAction]) -> Vec<u8> {
    let mut out = field(2, &[id; 32]);
    for a in actions {
        let sealed = ShieldedOutput::<OrchardDomain>::enc_ciphertext_compact(a);
        let key = ShieldedOutput::<OrchardDomain>::ephemeral_key(a);
        out.extend(field(6, &[field(1, &a.nullifier().to_bytes()), field(2, &a.cmx().to_bytes()), field(3, &key.0), field(4, sealed.as_ref())].concat()));
    }
    field(7, &out)
}
fn block(height: u8, txs: &[Vec<u8>]) -> Vec<u8> {
    let body = [int(2, height.into()), field(3, &[height; 32]), field(4, &[height - 1; 32]), int(5, 1000), txs.concat()].concat();
    [vec![0], (body.len() as u32).to_be_bytes().to_vec(), body].concat()
}

struct Maker(StdRng);
impl Maker {
    /// The mark of a note of somebody else.
    fn stranger(&mut self) -> Nullifier {
        let mut b = [0u8; 32];
        self.0.fill_bytes(&mut b);
        b[31] &= 0x3f;
        Nullifier::from_bytes(&b).unwrap()
    }
    fn pay(&mut self, spends: Nullifier, to: Address, zat: u64) -> (CompactAction, Note) {
        fake_compact_action(&mut self.0, spends, to, NoteValue::from_raw(zat), None)
    }
}

/// Three blocks. Block 11 spends the gift of block 10.
fn story(a: &Cause, b: &Cause) -> Vec<Vec<u8>> {
    let mut m = Maker(StdRng::seed_from_u64(25));
    let (s1, s2, s3, s4) = (m.stranger(), m.stranger(), m.stranger(), m.stranger());
    let (gift, note) = m.pay(s1, a.address(Scope::External), 100_000);
    let spent = note.nullifier(&a.full);
    let (change, _) = m.pay(spent, a.address(Scope::Internal), 60_000);
    let (own, _) = m.pay(s2, a.address(Scope::External), 10_000);
    let (to_b, _) = m.pay(s3, b.address(Scope::External), 20_000);
    let (second, _) = m.pay(s4, a.address(Scope::External), 50_000);
    vec![block(10, &[tx(1, &[gift])]), block(11, &[tx(2, &[to_b, change, own])]), block(12, &[tx(3, &[second])])]
}

fn counter(causes: [&Cause; 2]) -> Counter {
    let mut c = Counter::new();
    for one in causes {
        c.add_key(&one.text).unwrap();
    }
    c.linked = true;
    c
}

fn lines(s: &Scan) -> String {
    let pool = |f: &hatful_counter::Found| format!("{:?}", f.pool).to_lowercase();
    s.found.iter().map(|f| format!("{} {} {} {}", f.txid, pool(f), f.index, f.key)).collect::<Vec<_>>().join("\n")
}

/// What a count needs: every note (whose, gift or not, how much, block) and the blocks of the spends.
type Books = (Vec<(usize, bool, u64, u64)>, Vec<u64>);

fn read(causes: [&Cause; 2], parts: &[Vec<u8>], helped: bool) -> Books {
    let mut main = counter(causes);
    let (mut notes, mut spends) = (Vec::new(), Vec::new());
    for part in parts {
        if helped {
            main.known(&lines(&counter(causes).scan(part).unwrap())).unwrap();
        }
        let got = main.scan(part).unwrap();
        notes.extend(got.found.iter().map(|f| (f.key, f.gift, f.zat, f.height)));
        spends.extend(got.spent.iter().map(|s| s.height));
    }
    notes.sort();
    (notes, spends)
}

#[test]
fn change_and_payments_to_itself_are_not_gifts() {
    let (a, b) = (cause(7), cause(9));
    let blocks = story(&a, &b);
    let (notes, spends) = read([&a, &b], &[blocks.concat()], false);
    assert_eq!(notes, vec![(0, false, 10_000, 11), (0, false, 60_000, 11), (0, true, 50_000, 12), (0, true, 100_000, 10), (1, true, 20_000, 11)]);
    assert_eq!(spends, vec![11]);
}

#[test]
fn the_books_are_the_same_in_parts_and_with_helpers() {
    let (a, b) = (cause(7), cause(9));
    let blocks = story(&a, &b);
    let whole = read([&a, &b], &[blocks.concat()], false);
    assert_eq!(read([&a, &b], &blocks, false), whole, "in parts");
    assert_eq!(read([&a, &b], &blocks, true), whole, "in parts, with helpers");
    assert_eq!(read([&a, &b], &[blocks.concat()], true), whole, "in one read, with a helper");
}

#[test]
fn a_helper_alone_would_be_wrong() {
    // It reads block 11 without block 10. So it does not know that the cause pays here, takes the
    // payment to itself for a gift, and misses the change. That is why the main counter decides.
    let (a, b) = (cause(7), cause(9));
    let got = counter([&a, &b]).scan(&story(&a, &b)[1]).unwrap();
    assert!(got.found.iter().any(|f| f.key == 0 && f.gift && f.zat == 10_000));
    assert!(!got.found.iter().any(|f| f.zat == 60_000));
}

#[test]
fn a_known_note_that_is_not_there_changes_nothing() {
    let (a, b) = (cause(7), cause(9));
    let blocks = story(&a, &b);
    let mut c = counter([&a, &b]);
    c.known(&format!("{} orchard 0 1\n{} orchard 5 0", "01".repeat(32), "02".repeat(32))).unwrap();
    assert!(c.scan(&blocks[0]).unwrap().found.is_empty(), "the note is not for the second cause");
    assert!(c.known("nonsense").is_err());
    assert!(c.known(&format!("{} orchard 0 2", "01".repeat(32))).is_err(), "there is no third key");
}

/// Writes the three blocks to a file, for the test of the JavaScript side:
///   STORY_OUT=../count/test/spend-blocks.json cargo test --release -- --ignored
#[test]
#[ignore]
fn write_the_story() {
    let (a, b) = (cause(7), cause(9));
    let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let blocks: Vec<String> = story(&a, &b).iter().map(|x| format!("    \"{}\"", hex(x))).collect();
    let out = format!(
        "{{\n  \"what\": \"Made by counter/tests/spend.rs. Not from any network. Block 11 spends the gift of block 10.\",\n  \"causes\": [{{ \"id\": 1, \"key\": \"{}\" }}, {{ \"id\": 2, \"key\": \"{}\" }}],\n  \"from\": 10,\n  \"blocks\": [\n{}\n  ]\n}}\n",
        a.text, b.text, blocks.join(",\n")
    );
    std::fs::write(std::env::var("STORY_OUT").unwrap(), out).unwrap();
}
