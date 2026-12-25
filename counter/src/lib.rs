//! Counts the hidden gifts of a cause with its public counting key.
//!
//! What goes in: the answer of any public Zcash light server (compact blocks), and one or more
//! counting keys. What comes out: the payments that those keys can open, and which of them were
//! spent later. A counting key can look. It cannot spend.
//!
//! The file is built to one small .wasm file. The same file runs in the visitor's browser, in the
//! keeper and in the command line count, so all three follow the same rules. It makes no network
//! call, it opens no file and it reads no clock: bytes go in, text comes out.
//!
//! The rules of the count:
//!   - Only the hidden pools with Orchard style notes are read: Ironwood (field 9 of a compact
//!     transaction) and the older Orchard pool (field 6).
//!   - A gift is a note that the cause's public address received, in a payment that the cause did
//!     not make itself. Change and payments to itself are not gifts.
//!   - What a cause holds is the sum of all its notes that are not spent.
use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt::Write;

use orchard::keys::{FullViewingKey, PreparedIncomingViewingKey, Scope};
use orchard::note::{ExtractedNoteCommitment, Nullifier};
use orchard::note_encryption::{CompactAction, IronwoodDomain, NoteBytesData, OrchardDomain, ENC_CIPHERTEXT_SIZE};
use orchard::Note;
use zcash_address::unified::{Container, Encoding, Fvk, Ufvk, Uitem};
use zcash_note_encryption::{batch, try_compact_note_decryption, try_note_decryption, BatchDomain, Domain, EphemeralKeyBytes, ShieldedOutput};

/// Size of one action as it is kept in the result: nullifier, commitment, one time key, and the
/// first 52 bytes of the sealed note.
pub const ACTION_BYTES: usize = 32 + 32 + 32 + 52;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Pool {
    Ironwood,
    Orchard,
}

impl Pool {
    fn name(self) -> &'static str {
        match self {
            Pool::Ironwood => "ironwood",
            Pool::Orchard => "orchard",
        }
    }
}

struct Key {
    full: FullViewingKey,
    /// Opens what the cause's public address received.
    outside: PreparedIncomingViewingKey,
    /// Opens the change of the cause's own payments.
    change: PreparedIncomingViewingKey,
}

/// One note that a key opened.
#[derive(Clone, Debug)]
pub struct Found {
    pub key: usize,
    pub pool: Pool,
    /// True for a gift. False for change, or for a payment of the cause to itself.
    pub gift: bool,
    pub txid: String,
    /// Place of the note among the actions of its pool in that transaction.
    pub index: usize,
    pub zat: u64,
    pub height: u64,
    pub time: u64,
    /// The mark that appears on the chain when this note is spent.
    pub mark: [u8; 32],
    pub action: [u8; ACTION_BYTES],
}

/// A note of one of the keys that was spent.
#[derive(Clone, Debug)]
pub struct Spent {
    pub mark: [u8; 32],
    pub txid: String,
    pub height: u64,
}

#[derive(Default)]
pub struct Counter {
    keys: Vec<Key>,
    /// The marks of unspent notes, and whose note it is.
    watch: HashMap<[u8; 32], usize>,
    /// Height and hash of the last block, when blocks must follow each other without a gap.
    last: Option<(u64, [u8; 32])>,
    /// True when every block must follow the one before it.
    pub linked: bool,
    /// Where the received notes of the next blocks are, when helpers have looked for them already.
    known: Option<HashMap<(String, Pool, usize), usize>>,
}

/// What one call of `scan` read.
#[derive(Default, Debug)]
pub struct Scan {
    pub blocks: usize,
    pub actions: usize,
    pub first: u64,
    pub height: u64,
    pub hash: String,
    pub found: Vec<Found>,
    pub spent: Vec<Spent>,
}

/// A wallet's full viewing key often shows more than a giving round needs: the old hidden pool and
/// the open addresses too. This keeps only the part that the count uses, as a key of its own. So a
/// cause publishes nothing else.
pub fn counting_key(text: &str) -> Result<String, String> {
    let (network, revision, key) = Ufvk::decode(text.trim()).map_err(|e| format!("that is not a full viewing key: {e}"))?;
    let part: Vec<_> = key.items().into_iter().filter(|item| matches!(item, Fvk::Orchard(_))).map(Uitem::Data).collect();
    if part.is_empty() {
        return Err("this key cannot open the hidden pools that gifts use".into());
    }
    Ok(Ufvk::try_from_items(revision, part).map_err(|e| format!("the key could not be made: {e}"))?.encode(&network))
}

// ---- reading the light server's answer ----------------------------------------------------------

enum Field<'a> {
    Number(u64),
    Bytes(&'a [u8]),
}

/// A reader for the plain parts of protobuf that compact blocks use.
struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Reader { bytes, at: 0 }
    }

    fn number(&mut self) -> Result<u64, String> {
        let mut out = 0u64;
        for shift in (0..64).step_by(7) {
            let b = *self.bytes.get(self.at).ok_or("a block ends in the middle of a number")?;
            self.at += 1;
            out |= u64::from(b & 0x7f) << shift;
            if b & 0x80 == 0 {
                return Ok(out);
            }
        }
        Err("a number in a block is too long".into())
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(n).filter(|e| *e <= self.bytes.len()).ok_or("a block ends too early")?;
        let part = &self.bytes[self.at..end];
        self.at = end;
        Ok(part)
    }

    fn next(&mut self) -> Result<Option<(u64, Field<'a>)>, String> {
        if self.at == self.bytes.len() {
            return Ok(None);
        }
        let tag = self.number()?;
        let value = match tag & 7 {
            0 => Field::Number(self.number()?),
            1 => Field::Bytes(self.take(8)?),
            2 => {
                let n = self.number()? as usize;
                Field::Bytes(self.take(n)?)
            }
            5 => Field::Bytes(self.take(4)?),
            other => return Err(format!("a block holds a part of an unknown kind ({other})")),
        };
        Ok(Some((tag >> 3, value)))
    }
}

struct Action {
    pool: Pool,
    index: usize,
    /// None when the nullifier or the commitment is not a value that the chain could hold.
    compact: Option<CompactAction>,
    bytes: [u8; ACTION_BYTES],
}

struct Tx {
    id: [u8; 32],
    actions: Vec<Action>,
}

struct Block {
    height: u64,
    hash: [u8; 32],
    before: [u8; 32],
    time: u64,
    txs: Vec<Tx>,
}

fn fixed(bytes: &[u8], what: &str) -> Result<[u8; 32], String> {
    bytes.try_into().map_err(|_| format!("{what} is not 32 bytes long"))
}

fn compact(bytes: &[u8; ACTION_BYTES]) -> Option<CompactAction> {
    let part = |from: usize| -> [u8; 32] { bytes[from..from + 32].try_into().unwrap() };
    let nullifier = Option::from(Nullifier::from_bytes(&part(0)))?;
    let commitment = Option::from(ExtractedNoteCommitment::from_bytes(&part(32)))?;
    Some(CompactAction::from_parts(nullifier, commitment, EphemeralKeyBytes(part(64)), bytes[96..].try_into().unwrap()))
}

fn read_action(bytes: &[u8], pool: Pool, index: usize) -> Result<Action, String> {
    let mut out = [0u8; ACTION_BYTES];
    let mut r = Reader::new(bytes);
    while let Some((field, value)) = r.next()? {
        if let (1..=4, Field::Bytes(b)) = (field, value) {
            let (from, len) = [(0, 32), (32, 32), (64, 32), (96, 52)][field as usize - 1];
            if b.len() != len {
                return Err("a hidden payment in a block has the wrong size".into());
            }
            out[from..from + len].copy_from_slice(b);
        }
    }
    Ok(Action { pool, index, compact: compact(&out), bytes: out })
}

fn read_tx(bytes: &[u8]) -> Result<Tx, String> {
    let mut id = [0u8; 32];
    let mut actions = Vec::new();
    let (mut ironwood, mut orchard) = (0, 0);
    let mut r = Reader::new(bytes);
    while let Some((field, value)) = r.next()? {
        match (field, value) {
            (2, Field::Bytes(b)) => id = fixed(b, "a transaction number")?,
            (6, Field::Bytes(b)) => {
                actions.push(read_action(b, Pool::Orchard, orchard)?);
                orchard += 1;
            }
            (9, Field::Bytes(b)) => {
                actions.push(read_action(b, Pool::Ironwood, ironwood)?);
                ironwood += 1;
            }
            _ => {}
        }
    }
    Ok(Tx { id, actions })
}

fn read_block(bytes: &[u8]) -> Result<Block, String> {
    let mut block = Block { height: 0, hash: [0; 32], before: [0; 32], time: 0, txs: Vec::new() };
    let mut r = Reader::new(bytes);
    while let Some((field, value)) = r.next()? {
        match (field, value) {
            (2, Field::Number(n)) => block.height = n,
            (3, Field::Bytes(b)) => block.hash = fixed(b, "a block hash")?,
            (4, Field::Bytes(b)) => block.before = fixed(b, "a block hash")?,
            (5, Field::Number(n)) => block.time = n,
            (7, Field::Bytes(b)) => {
                let tx = read_tx(b)?;
                if !tx.actions.is_empty() {
                    block.txs.push(tx);
                }
            }
            _ => {}
        }
    }
    if block.height == 0 {
        return Err("a block came without its height".into());
    }
    Ok(block)
}

/// Splits a gRPC answer into its messages. Returns the messages and the server's closing words.
fn messages(body: &[u8]) -> Result<(Vec<&[u8]>, Option<String>), String> {
    let mut out = Vec::new();
    let mut closing = None;
    let mut at = 0;
    while at < body.len() {
        let head = body.get(at..at + 5).ok_or("the answer of the light server ends too early")?;
        let len = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
        let message = body.get(at + 5..at + 5 + len).ok_or("the answer of the light server ends too early")?;
        if head[0] & 0x80 != 0 {
            closing = Some(String::from_utf8_lossy(message).into_owned());
        } else if head[0] & 1 != 0 {
            return Err("the light server sent a packed answer".into());
        } else {
            out.push(message);
        }
        at += 5 + len;
    }
    Ok((out, closing))
}

fn refused(closing: &str) -> Option<String> {
    let read = |name: &str| closing.lines().find_map(|l| l.trim().strip_prefix(name).map(|v| v.trim().to_string()));
    match read("grpc-status:") {
        Some(code) if code != "0" => Some(format!("the light server refused: {} (code {code})", read("grpc-message:").unwrap_or_default())),
        _ => None,
    }
}

// ---- counting -----------------------------------------------------------------------------------

fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(s, "{b:02x}");
    }
    s
}

/// Hashes and transaction numbers are shown with their bytes in reverse order.
fn shown(bytes: &[u8; 32]) -> String {
    let mut b = *bytes;
    b.reverse();
    hex(&b)
}

/// Tries every key on every action of one pool. Returns the note and the key that opened it.
fn open_all<D: BatchDomain>(keys: &[D::IncomingViewingKey], outputs: Vec<(D, CompactAction)>) -> Vec<Option<(D::Note, usize)>>
where
    CompactAction: ShieldedOutput<D>,
{
    batch::try_compact_note_decryption(keys, &outputs).into_iter().map(|r| r.map(|((note, _), key)| (note, key))).collect()
}

fn open_one(key: &PreparedIncomingViewingKey, action: &Action) -> Option<Note> {
    let c = action.compact.as_ref()?;
    match action.pool {
        Pool::Ironwood => try_compact_note_decryption(&IronwoodDomain::for_compact_action(c), key, c).map(|r| r.0),
        Pool::Orchard => try_compact_note_decryption(&OrchardDomain::for_compact_action(c), key, c).map(|r| r.0),
    }
}

impl Counter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a counting key (a unified full viewing key). Returns its number.
    pub fn add_key(&mut self, text: &str) -> Result<usize, String> {
        let (_, _, key) = Ufvk::decode(text.trim()).map_err(|e| format!("that is not a counting key: {e}"))?;
        let full = key
            .items()
            .iter()
            .find_map(|item| match item {
                Fvk::Orchard(data) => FullViewingKey::from_bytes(&data),
                _ => None,
            })
            .ok_or("this counting key cannot open the hidden pools that gifts use")?;
        let outside = PreparedIncomingViewingKey::new(&full.to_ivk(Scope::External));
        let change = PreparedIncomingViewingKey::new(&full.to_ivk(Scope::Internal));
        self.keys.push(Key { full, outside, change });
        Ok(self.keys.len() - 1)
    }

    /// Watches for the spending of a note that an earlier count found.
    pub fn watch(&mut self, key: usize, mark: [u8; 32]) {
        self.watch.insert(mark, key);
    }

    /// Says where the received notes of the next blocks are. Trying every key on every payment is
    /// nearly all of the work, so helpers can do that part for many blocks at the same time. Each
    /// line is one note: the transaction number, the pool, the place in the pool, the key's number.
    /// The next `scan` opens only these, and still finds spent notes and change by itself.
    pub fn known(&mut self, lines: &str) -> Result<(), String> {
        let mut known = HashMap::new();
        for line in lines.lines() {
            let part: Vec<&str> = line.split(' ').collect();
            let [txid, pool, index, key] = part[..] else { return Err("a known note has four parts".into()) };
            let pool = if pool == Pool::Ironwood.name() { Pool::Ironwood } else { Pool::Orchard };
            let (index, key) = (index.parse().map_err(|_| "a place is a number")?, key.parse().map_err(|_| "a key's number is a number")?);
            if key >= self.keys.len() {
                return Err("no such key".into());
            }
            known.insert((txid.to_string(), pool, index), key);
        }
        self.known = Some(known);
        Ok(())
    }

    /// Reads a light server's answer: a list of whole blocks in a row.
    pub fn scan(&mut self, body: &[u8]) -> Result<Scan, String> {
        let (parts, closing) = messages(body)?;
        if let Some(why) = closing.as_deref().and_then(refused) {
            return Err(why);
        }
        let blocks = parts.into_iter().map(read_block).collect::<Result<Vec<_>, _>>()?;
        let mut out = Scan::default();

        // First open what can be opened, many at a time. That is much faster than one by one.
        let mut opened: HashMap<(usize, usize, usize), (Note, usize)> = HashMap::new();
        let keys: Vec<PreparedIncomingViewingKey> = self.keys.iter().map(|k| k.outside.clone()).collect();
        let known = self.known.take();
        for pool in [Pool::Ironwood, Pool::Orchard] {
            let mut place = Vec::new();
            let mut actions = Vec::new();
            for (b, block) in blocks.iter().enumerate() {
                for (t, tx) in block.txs.iter().enumerate() {
                    for (a, action) in tx.actions.iter().enumerate() {
                        if action.pool == pool {
                            out.actions += 1;
                            if let Some(c) = &action.compact {
                                place.push((b, t, a));
                                actions.push(c.clone());
                            }
                        }
                    }
                }
            }
            if keys.is_empty() || actions.is_empty() || known.is_some() {
                continue;
            }
            let results = match pool {
                Pool::Ironwood => open_all(&keys, actions.into_iter().map(|c| (IronwoodDomain::for_compact_action(&c), c)).collect()),
                Pool::Orchard => open_all(&keys, actions.into_iter().map(|c| (OrchardDomain::for_compact_action(&c), c)).collect()),
            };
            opened.extend(place.into_iter().zip(results).filter_map(|(p, r)| r.map(|r| (p, r))));
        }

        // Then go through the blocks in order, because a note can only be spent after it arrived.
        for (b, block) in blocks.iter().enumerate() {
            if self.linked {
                if let Some((height, hash)) = self.last {
                    if block.height != height + 1 {
                        return Err(format!("block {} came after block {height}: some blocks are missing", block.height));
                    }
                    if block.before != hash {
                        return Err(format!("block {} does not follow block {height}: the chain changed", block.height));
                    }
                }
            }
            for (t, tx) in block.txs.iter().enumerate() {
                if let Some(known) = known.as_ref().filter(|k| !k.is_empty()) {
                    let id = shown(&tx.id);
                    for (a, action) in tx.actions.iter().enumerate() {
                        let Some(key) = known.get(&(id.clone(), action.pool, action.index)) else { continue };
                        if let Some(note) = open_one(&self.keys[*key].outside, action) {
                            opened.insert((b, t, a), (note, *key));
                        }
                    }
                }
                let mut payers: Vec<usize> = Vec::new();
                for action in &tx.actions {
                    let mark: [u8; 32] = action.bytes[..32].try_into().unwrap();
                    if let Some(key) = self.watch.remove(&mark) {
                        payers.push(key);
                        out.spent.push(Spent { mark, txid: shown(&tx.id), height: block.height });
                    }
                }
                for (a, action) in tx.actions.iter().enumerate() {
                    // Change can only be in a payment that this key made.
                    let hit = opened.remove(&(b, t, a)).or_else(|| payers.iter().find_map(|k| open_one(&self.keys[*k].change, action).map(|n| (n, *k))));
                    let Some((note, key)) = hit else { continue };
                    let mark = note.nullifier(&self.keys[key].full).to_bytes();
                    self.watch.insert(mark, key);
                    out.found.push(Found {
                        key,
                        pool: action.pool,
                        gift: !payers.contains(&key) && note.value().inner() > 0,
                        txid: shown(&tx.id),
                        index: action.index,
                        zat: note.value().inner(),
                        height: block.height,
                        time: block.time,
                        mark,
                        action: action.bytes,
                    });
                }
            }
            if out.blocks == 0 {
                out.first = block.height;
            }
            out.blocks += 1;
            out.height = block.height;
            out.hash = shown(&block.hash);
            self.last = Some((block.height, block.hash));
        }
        Ok(out)
    }

    /// Reads the sealed note of a gift. The light server's full copy of the transaction is needed.
    pub fn sealed_note(&self, key: usize, pool: Pool, action: &[u8; ACTION_BYTES], tx: &[u8]) -> Result<Vec<u8>, String> {
        let key = self.keys.get(key).ok_or("no such key")?;
        let small = compact(action).ok_or("that is not a hidden payment")?;
        // In a transaction, the commitment and the one time key stand right before the sealed note.
        let near = &action[32..96];
        let at = tx.windows(near.len()).position(|w| w == near).ok_or("this transaction does not hold that gift")? + near.len();
        let sealed: [u8; ENC_CIPHERTEXT_SIZE] = tx
            .get(at..at + ENC_CIPHERTEXT_SIZE)
            .and_then(|s| s.try_into().ok())
            .ok_or("the transaction ends too early")?;
        let whole = Whole {
            commitment: Option::from(ExtractedNoteCommitment::from_bytes(&action[32..64].try_into().unwrap())).ok_or("that is not a hidden payment")?,
            one_time_key: action[64..96].try_into().unwrap(),
            sealed: NoteBytesData(sealed),
        };
        let words = match pool {
            Pool::Ironwood => try_note_decryption(&IronwoodDomain::for_compact_action(&small), &key.outside, &whole).map(|r| r.2),
            Pool::Orchard => try_note_decryption(&OrchardDomain::for_compact_action(&small), &key.outside, &whole).map(|r| r.2),
        };
        words.map(|w| w.to_vec()).ok_or_else(|| "this key cannot open the sealed note".into())
    }
}

/// A whole sealed note, as it stands in the full transaction.
struct Whole {
    commitment: ExtractedNoteCommitment,
    one_time_key: [u8; 32],
    sealed: NoteBytesData<ENC_CIPHERTEXT_SIZE>,
}

impl<D> ShieldedOutput<D> for Whole
where
    D: Domain<
        ExtractedCommitment = ExtractedNoteCommitment,
        NoteCiphertextBytes = NoteBytesData<ENC_CIPHERTEXT_SIZE>,
        CompactNoteCiphertextBytes = NoteBytesData<52>,
    >,
{
    fn ephemeral_key(&self) -> EphemeralKeyBytes {
        EphemeralKeyBytes(self.one_time_key)
    }
    fn cmstar(&self) -> &ExtractedNoteCommitment {
        &self.commitment
    }
    fn enc_ciphertext(&self) -> Option<&NoteBytesData<ENC_CIPHERTEXT_SIZE>> {
        Some(&self.sealed)
    }
    fn enc_ciphertext_compact(&self) -> NoteBytesData<52> {
        NoteBytesData(self.sealed.0[..52].try_into().unwrap())
    }
}

impl Scan {
    pub fn json(&self) -> String {
        let mut s = format!(
            "{{\"blocks\":{},\"actions\":{},\"first\":{},\"height\":{},\"hash\":\"{}\",\"found\":[",
            self.blocks, self.actions, self.first, self.height, self.hash
        );
        for (i, f) in self.found.iter().enumerate() {
            let _ = write!(
                s,
                "{}{{\"key\":{},\"pool\":\"{}\",\"gift\":{},\"txid\":\"{}\",\"index\":{},\"zat\":\"{}\",\"height\":{},\"time\":{},\"mark\":\"{}\",\"action\":\"{}\"}}",
                if i > 0 { "," } else { "" },
                f.key, f.pool.name(), f.gift, f.txid, f.index, f.zat, f.height, f.time, hex(&f.mark), hex(&f.action)
            );
        }
        s.push_str("],\"spent\":[");
        for (i, p) in self.spent.iter().enumerate() {
            let _ = write!(s, "{}{{\"mark\":\"{}\",\"txid\":\"{}\",\"height\":{}}}", if i > 0 { "," } else { "" }, hex(&p.mark), p.txid, p.height);
        }
        s.push_str("]}");
        s
    }
}

// ---- the door to JavaScript ---------------------------------------------------------------------
//
// JavaScript asks for room with `room`, writes its bytes there, and passes the place and the length.
// Every call returns 0 when it worked. `said` and `said_len` then point at the answer, or at the
// reason in plain words when the call returned 1.

thread_local! {
    static COUNTER: RefCell<Counter> = RefCell::new(Counter::new());
    static SAID: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn say(result: Result<Vec<u8>, String>) -> i32 {
    let (code, bytes) = match result {
        Ok(b) => (0, b),
        Err(why) => (1, why.into_bytes()),
    };
    SAID.with(|s| *s.borrow_mut() = bytes);
    code
}

/// # Safety
/// `at` and `len` must describe bytes that `room` gave out and that JavaScript has filled.
unsafe fn given<'a>(at: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(at, len)
    }
}

#[no_mangle]
pub extern "C" fn room(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let at = v.as_mut_ptr();
    std::mem::forget(v);
    at
}

/// # Safety
/// `at` must come from `room` with the same `len`.
#[no_mangle]
pub unsafe extern "C" fn give_back(at: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(at, 0, len.max(1)));
}

#[no_mangle]
pub extern "C" fn said() -> *const u8 {
    SAID.with(|s| s.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn said_len() -> usize {
    SAID.with(|s| s.borrow().len())
}

/// Starts a new count and forgets all keys. With `linked` = 1, every block must follow the last one.
#[no_mangle]
pub extern "C" fn start(linked: i32) {
    COUNTER.with(|c| {
        *c.borrow_mut() = Counter::new();
        c.borrow_mut().linked = linked != 0;
    });
}

/// # Safety
/// See `given`.
#[no_mangle]
pub unsafe extern "C" fn add_key(at: *const u8, len: usize) -> i32 {
    let text = String::from_utf8_lossy(given(at, len)).into_owned();
    say(COUNTER.with(|c| c.borrow_mut().add_key(&text)).map(|n| n.to_string().into_bytes()))
}

/// # Safety
/// See `given`. The bytes are the text of a wallet's full viewing key. The answer is the counting key.
#[no_mangle]
pub unsafe extern "C" fn narrow_key(at: *const u8, len: usize) -> i32 {
    say(counting_key(&String::from_utf8_lossy(given(at, len))).map(String::into_bytes))
}

/// # Safety
/// See `given`. The bytes are one 32 byte mark.
#[no_mangle]
pub unsafe extern "C" fn watch(key: usize, at: *const u8, len: usize) -> i32 {
    say(match given(at, len).try_into() {
        Ok(mark) => {
            COUNTER.with(|c| c.borrow_mut().watch(key, mark));
            Ok(Vec::new())
        }
        Err(_) => Err("a mark is 32 bytes long".into()),
    })
}

/// # Safety
/// See `given`. The bytes are text: one line for each note that a helper found.
#[no_mangle]
pub unsafe extern "C" fn known(at: *const u8, len: usize) -> i32 {
    let text = String::from_utf8_lossy(given(at, len)).into_owned();
    say(COUNTER.with(|c| c.borrow_mut().known(&text)).map(|_| Vec::new()))
}

/// # Safety
/// See `given`. The bytes are the whole answer of a light server.
#[no_mangle]
pub unsafe extern "C" fn scan(at: *const u8, len: usize) -> i32 {
    let body = given(at, len);
    say(COUNTER.with(|c| c.borrow_mut().scan(body)).map(|s| s.json().into_bytes()))
}

/// # Safety
/// See `given`. The bytes are the 148 bytes of the action, then the whole transaction.
#[no_mangle]
pub unsafe extern "C" fn sealed_note(key: usize, ironwood: i32, at: *const u8, len: usize) -> i32 {
    let bytes = given(at, len);
    if len < ACTION_BYTES {
        return say(Err("the gift is missing".into()));
    }
    let action: [u8; ACTION_BYTES] = bytes[..ACTION_BYTES].try_into().unwrap();
    let pool = if ironwood != 0 { Pool::Ironwood } else { Pool::Orchard };
    say(COUNTER.with(|c| c.borrow().sealed_note(key, pool, &action, &bytes[ACTION_BYTES..])))
}
