// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {ZcashMessage} from "./lib/ZcashMessage.sol";

/// @title Hatful: a locked match that hidden gifts unlock
/// @notice A sponsor locks match money for ONE cause. Givers pay hidden ZEC to that cause on
///         Zcash. Each cause publishes a counting key, so anyone can count its gifts and post
///         the count here. Each counted unit unlocks the same amount of match, and the contract
///         pays it to the cause. What is still locked at the end goes back to the sponsors.
///
///         Rules that keep it honest:
///         - Each cause has its own match. A cause can never draw another cause's match.
///         - The count is the balance the cause HOLDS, not the sum of what arrived. So sending
///           one coin round and round unlocks nothing new.
///         - Anyone may post a count with a bond. Anyone may challenge it with the same bond.
///           The named counters settle a challenge, and the loser pays the winner.
///         - A gift can carry a giver's pass in its sealed note. The count holds a fingerprint of
///           all passes, so the contract GiverPass can check later that somebody gave, without
///           learning which gift was theirs.
///
///         What it cannot do: it cannot tell if a cause gave to itself. A cause that owns real
///         ZEC can unlock the same amount of its own match. So a sponsor should lock a match
///         only for a cause it trusts.
contract Hatful is ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Waiting, // posted, can still be challenged
        Challenged, // waits for the counters
        Final, // accepted
        Rejected, // the counters said it was wrong
        Void // the counters did not answer in time
    }

    struct Cause {
        string name;
        bytes32 keyHash; // SHA-256 of the cause's public counting key, so the key cannot be swapped
        address payout; // where the unlocked match is paid on BNB Chain
        address zSigner; // address form of the cause's Zcash wallet signing key (zero if none)
        uint64 zNonce; // number of payout changes made with that key
        uint128 locked; // match locked by sponsors, in units of the match token
        uint128 paid; // match already paid to the cause, in units of the match token
        uint64 peakHeld; // highest balance the cause was seen to hold, in zatoshi
        uint64 lastHeight; // Zcash block of the last accepted count
        uint32 gifts; // gifts in the last accepted count
        bytes32 giftsRoot; // Merkle root of the gifts in the last accepted count
        bytes32 passRoot; // Merkle root of the giver's passes in the last accepted count
        uint64 waitingPost; // id of the count that is not settled yet (0 = none)
    }

    /// @notice What a counter finds when it counts one cause up to one Zcash block.
    struct Tally {
        uint64 height; // Zcash block the count was taken at
        uint64 heldZat; // balance held at that block, in zatoshi
        uint32 gifts; // number of gifts received up to that block
        bytes32 root; // Merkle root of those gifts
        bytes32 passRoot; // Merkle root of the giver's passes in the sealed notes (zero if none)
    }

    struct Post {
        uint32 causeId;
        Tally tally;
        address poster;
        address challenger;
        uint64 postedAt;
        uint64 challengedAt;
        Status status;
    }

    /// @notice Everything a page needs to show the round, in one answer.
    struct Board {
        uint64 time; // the clock of BNB Chain
        uint64 openHeight;
        uint64 closeHeight;
        uint64 postDeadline;
        uint32 challengeWindow;
        uint32 resolveWindow;
        uint256 bond;
        address matchToken;
        uint256 unitsPerZat;
        uint64 postTotal;
        Cause[] causes;
        Post[] open; // for each cause its count that is not settled yet, or an empty one
    }

    bytes32 public constant COUNT_TYPEHASH =
        keccak256("Count(uint32 causeId,uint64 height,uint64 heldZat,uint32 gifts,bytes32 root,bytes32 passRoot)");
    bytes32 public constant REJECT_TYPEHASH = keccak256("Reject(uint64 postId)");

    /// @notice The match token. The ZEC token on BNB Chain has 18 decimals. ZEC itself has 8.
    IERC20 public immutable matchToken;
    /// @notice Units of the match token that match one zatoshi (1 ZEC = 100,000,000 zatoshi).
    uint256 public immutable unitsPerZat;
    address public immutable organizer;
    /// @notice First Zcash block whose gifts count in this round. With it, every counter begins at
    ///         the same place, so two honest counts are always the same.
    uint64 public immutable openHeight;
    /// @notice Last Zcash block whose gifts count in this round.
    uint64 public immutable closeHeight;
    /// @notice BNB Chain time after which no new count and no new match is accepted.
    uint64 public immutable postDeadline;
    /// @notice Seconds in which a posted count can be challenged.
    uint32 public immutable challengeWindow;
    /// @notice Seconds the counters have to settle a challenge.
    uint32 public immutable resolveWindow;
    /// @notice Bond in BNB that a poster and a challenger each put down.
    uint256 public immutable bond;
    /// @notice How many counters must agree to settle a challenge.
    uint8 public immutable quorum;

    address[] public counters;
    mapping(address => bool) public isCounter;

    uint32 public causeCount;
    uint64 public postTotal;
    mapping(uint32 => Cause) private _causes;
    mapping(uint64 => Post) private _posts;
    /// @notice cause => sponsor => match that sponsor locked
    mapping(uint32 => mapping(address => uint128)) public contributed;
    /// @notice cause => sponsor => took the leftover back
    mapping(uint32 => mapping(address => bool)) public refunded;
    /// @notice cause => fingerprint of giver's passes => it was part of an accepted count
    mapping(uint32 => mapping(bytes32 => bool)) public passRootAccepted;
    /// @notice Bond money a person can take out with `withdrawBond`.
    mapping(address => uint256) public bondOwed;

    event CauseAdded(uint32 indexed causeId, string name, bytes32 keyHash, address payout, address zSigner);
    event MatchLocked(uint32 indexed causeId, address indexed sponsor, uint256 amount, uint256 lockedTotal);
    event CountPosted(uint64 indexed postId, uint32 indexed causeId, Tally tally, address poster);
    event CountChallenged(uint64 indexed postId, address challenger);
    event CountFinal(uint64 indexed postId, uint32 indexed causeId, Tally tally);
    event CountRejected(uint64 indexed postId, address challenger);
    event CountVoid(uint64 indexed postId);
    event MatchPaid(uint32 indexed causeId, address indexed to, uint256 amount, uint256 paidTotal);
    event Refunded(uint32 indexed causeId, address indexed sponsor, uint256 amount);
    event PayoutChanged(uint32 indexed causeId, address payout, bool byZcashSignature);

    constructor(
        address token,
        uint64 openHeight_,
        uint64 closeHeight_,
        uint64 postDeadline_,
        uint32 challengeWindow_,
        uint32 resolveWindow_,
        uint256 bond_,
        address[] memory counters_,
        uint8 quorum_
    ) EIP712("Hatful", "2") {
        uint8 decimals = IERC20Metadata(token).decimals();
        require(decimals >= 8 && decimals <= 24, "match token must have 8 decimals or more");
        require(openHeight_ < closeHeight_, "the round ends before it begins");
        require(postDeadline_ > block.timestamp, "deadline is in the past");
        require(quorum_ > 0 && quorum_ <= counters_.length, "bad quorum");
        matchToken = IERC20(token);
        unitsPerZat = 10 ** (decimals - 8);
        organizer = msg.sender;
        openHeight = openHeight_;
        closeHeight = closeHeight_;
        postDeadline = postDeadline_;
        challengeWindow = challengeWindow_;
        resolveWindow = resolveWindow_;
        bond = bond_;
        quorum = quorum_;
        for (uint256 i = 0; i < counters_.length; i++) {
            require(counters_[i] != address(0) && !isCounter[counters_[i]], "bad counter");
            isCounter[counters_[i]] = true;
            counters.push(counters_[i]);
        }
    }

    // ----------------------------------------------------------------------------------------
    // Causes and matches
    // ----------------------------------------------------------------------------------------

    /// @notice The organizer adds a cause.
    /// @param keyHash SHA-256 of the cause's public counting key text.
    /// @param payout where the unlocked match is paid.
    /// @param zSigner address form of the cause's Zcash wallet signing key, or zero.
    function addCause(string calldata name, bytes32 keyHash, address payout, address zSigner)
        external
        returns (uint32 causeId)
    {
        require(msg.sender == organizer, "only the organizer");
        require(block.timestamp <= postDeadline, "the round is over");
        require(keyHash != bytes32(0), "counting key is missing");
        require(payout != address(0), "payout address is missing");
        causeId = ++causeCount;
        Cause storage c = _causes[causeId];
        c.name = name;
        c.keyHash = keyHash;
        c.payout = payout;
        c.zSigner = zSigner;
        emit CauseAdded(causeId, name, keyHash, payout, zSigner);
    }

    /// @notice A sponsor locks match money for one cause. Approve the token first.
    function lockMatch(uint32 causeId, uint128 amount) external nonReentrant {
        Cause storage c = _cause(causeId);
        require(amount > 0, "nothing to lock");
        require(block.timestamp <= postDeadline, "the round is over");
        uint256 before = matchToken.balanceOf(address(this));
        matchToken.safeTransferFrom(msg.sender, address(this), amount);
        require(matchToken.balanceOf(address(this)) - before == amount, "this token keeps a part of each payment");
        contributed[causeId][msg.sender] += amount;
        c.locked += amount;
        emit MatchLocked(causeId, msg.sender, amount, c.locked);
        _settle(causeId);
    }

    // ----------------------------------------------------------------------------------------
    // Counts
    // ----------------------------------------------------------------------------------------

    /// @notice Anyone posts a count of one cause's gifts, with the bond.
    function postCount(uint32 causeId, Tally calldata tally) external payable returns (uint64 postId) {
        Cause storage c = _cause(causeId);
        require(msg.value == bond, "send the exact bond");
        require(block.timestamp <= postDeadline, "the round is over");
        require(tally.height >= openHeight, "before the round began");
        require(tally.height <= closeHeight, "after the close of the round");
        require(tally.height > c.lastHeight, "an older count is already accepted");
        require(c.waitingPost == 0, "another count is not settled yet");
        postId = ++postTotal;
        _posts[postId] = Post({
            causeId: causeId,
            tally: tally,
            poster: msg.sender,
            challenger: address(0),
            postedAt: uint64(block.timestamp),
            challengedAt: 0,
            status: Status.Waiting
        });
        c.waitingPost = postId;
        emit CountPosted(postId, causeId, tally, msg.sender);
    }

    /// @notice Anyone who counted a different result challenges the post, with the same bond.
    function challenge(uint64 postId) external payable {
        Post storage p = _posts[postId];
        require(p.status == Status.Waiting, "this count cannot be challenged");
        require(block.timestamp < p.postedAt + challengeWindow, "the challenge time is over");
        require(msg.value == bond, "send the exact bond");
        p.status = Status.Challenged;
        p.challenger = msg.sender;
        p.challengedAt = uint64(block.timestamp);
        emit CountChallenged(postId, msg.sender);
    }

    /// @notice After the challenge time, anyone makes an unchallenged count final.
    function finalize(uint64 postId) external nonReentrant {
        Post storage p = _posts[postId];
        require(p.status == Status.Waiting, "this count is not waiting");
        require(block.timestamp >= p.postedAt + challengeWindow, "the challenge time is not over");
        p.status = Status.Final;
        bondOwed[p.poster] += bond;
        _accept(postId, p.causeId, p.tally);
    }

    /// @notice The counters settle a challenge by signing the count they found at that block.
    ///         If it equals the post, the poster wins both bonds. If not, the challenger does.
    ///         The count the counters signed is accepted either way.
    /// @param truth the count the counters found, at the same Zcash block as the post.
    /// @param signatures at least `quorum` counter signatures, sorted by signer address.
    function resolve(uint64 postId, Tally calldata truth, bytes[] calldata signatures) external nonReentrant {
        Post storage p = _posts[postId];
        require(p.status == Status.Challenged, "this count is not challenged");
        require(truth.height == p.tally.height, "count at the block of the post");
        _checkCounters(countDigest(p.causeId, truth), signatures);
        if (keccak256(abi.encode(truth)) == keccak256(abi.encode(p.tally))) {
            p.status = Status.Final;
            bondOwed[p.poster] += 2 * bond;
        } else {
            p.status = Status.Rejected;
            bondOwed[p.challenger] += 2 * bond;
            emit CountRejected(postId, p.challenger);
        }
        _accept(postId, p.causeId, truth);
    }

    /// @notice The counters throw out a post that cannot be counted at all, such as a count for a
    ///         Zcash block that does not exist yet. The challenger wins both bonds.
    function resolveInvalid(uint64 postId, bytes[] calldata signatures) external {
        Post storage p = _posts[postId];
        require(p.status == Status.Challenged, "this count is not challenged");
        _checkCounters(_hashTypedDataV4(keccak256(abi.encode(REJECT_TYPEHASH, postId))), signatures);
        p.status = Status.Rejected;
        _causes[p.causeId].waitingPost = 0;
        bondOwed[p.challenger] += 2 * bond;
        emit CountRejected(postId, p.challenger);
    }

    /// @notice If the counters do not settle a challenge in time, the post is dropped and both
    ///         sides get their bond back. Nothing is unlocked by it.
    function voidStale(uint64 postId) external {
        Post storage p = _posts[postId];
        require(p.status == Status.Challenged, "this count is not challenged");
        require(block.timestamp >= p.challengedAt + resolveWindow, "the counters still have time");
        p.status = Status.Void;
        _causes[p.causeId].waitingPost = 0;
        bondOwed[p.poster] += bond;
        bondOwed[p.challenger] += bond;
        emit CountVoid(postId);
    }

    /// @notice Pay a cause any match that is unlocked and not paid yet.
    function settle(uint32 causeId) external nonReentrant {
        _cause(causeId);
        _settle(causeId);
    }

    // ----------------------------------------------------------------------------------------
    // The end of the round
    // ----------------------------------------------------------------------------------------

    /// @notice True when no count can change this cause any more.
    function roundOver(uint32 causeId) public view returns (bool) {
        return block.timestamp > postDeadline && _causes[causeId].waitingPost == 0;
    }

    /// @notice A sponsor takes back their part of the match that no gift unlocked.
    function refund(uint32 causeId) external nonReentrant {
        Cause storage c = _cause(causeId);
        require(roundOver(causeId), "the round is not over for this cause");
        _settle(causeId);
        uint128 mine = contributed[causeId][msg.sender];
        require(mine > 0, "you locked nothing here");
        require(!refunded[causeId][msg.sender], "already taken back");
        refunded[causeId][msg.sender] = true;
        uint256 amount = (uint256(mine) * (c.locked - c.paid)) / c.locked;
        if (amount > 0) matchToken.safeTransfer(msg.sender, amount);
        emit Refunded(causeId, msg.sender, amount);
    }

    // ----------------------------------------------------------------------------------------
    // Where a cause is paid
    // ----------------------------------------------------------------------------------------

    /// @notice The current payout address moves the payout to a new address.
    function setPayout(uint32 causeId, address newPayout) external {
        Cause storage c = _cause(causeId);
        require(msg.sender == c.payout, "only the current payout address");
        require(newPayout != address(0), "payout address is missing");
        c.payout = newPayout;
        emit PayoutChanged(causeId, newPayout, false);
    }

    /// @notice The text a cause signs in its Zcash wallet to move its payout.
    function payoutMessage(uint32 causeId, address newPayout) public view returns (string memory) {
        return string.concat(
            "Hatful: pay the match for cause ",
            Strings.toString(causeId),
            " to ",
            Strings.toHexString(newPayout),
            ". Round ",
            Strings.toHexString(address(this)),
            " on chain ",
            Strings.toString(block.chainid),
            ". Change number ",
            Strings.toString(_causes[causeId].zNonce),
            "."
        );
    }

    /// @notice A cause moves its payout with a message signed in its Zcash wallet. The cause
    ///         needs no BNB and no BNB wallet to do this: anyone can send the signed message in.
    function setPayoutWithZcashSignature(uint32 causeId, address newPayout, bytes calldata signature) external {
        Cause storage c = _cause(causeId);
        require(c.zSigner != address(0), "this cause has no Zcash signing key");
        require(newPayout != address(0), "payout address is missing");
        address signer = ZcashMessage.recover(bytes(payoutMessage(causeId, newPayout)), signature);
        require(signer == c.zSigner, "not signed by the cause's Zcash wallet");
        c.zNonce += 1;
        c.payout = newPayout;
        emit PayoutChanged(causeId, newPayout, true);
    }

    // ----------------------------------------------------------------------------------------
    // Reading
    // ----------------------------------------------------------------------------------------

    function getCause(uint32 causeId) external view returns (Cause memory) {
        return _causes[causeId];
    }

    function getPost(uint64 postId) external view returns (Post memory) {
        return _posts[postId];
    }

    function counterList() external view returns (address[] memory) {
        return counters;
    }

    /// @notice The whole round in one answer: the rules, every cause, and every open count.
    function board() external view returns (Board memory b) {
        b.time = uint64(block.timestamp);
        b.openHeight = openHeight;
        b.closeHeight = closeHeight;
        b.postDeadline = postDeadline;
        b.challengeWindow = challengeWindow;
        b.resolveWindow = resolveWindow;
        b.bond = bond;
        b.matchToken = address(matchToken);
        b.unitsPerZat = unitsPerZat;
        b.postTotal = postTotal;
        b.causes = new Cause[](causeCount);
        b.open = new Post[](causeCount);
        for (uint32 i = 0; i < causeCount; i++) {
            b.causes[i] = _causes[i + 1];
            b.open[i] = _posts[b.causes[i].waitingPost];
        }
    }

    /// @notice Match that gifts have unlocked so far for a cause, in units of the match token.
    function unlocked(uint32 causeId) public view returns (uint128) {
        Cause storage c = _causes[causeId];
        uint256 earned = uint256(c.peakHeld) * unitsPerZat;
        return earned < c.locked ? uint128(earned) : c.locked;
    }

    /// @notice True if one gift is part of the last accepted count of a cause.
    /// @param txid the Zcash transaction id, as shown by a block explorer.
    /// @param index the output number inside that transaction.
    /// @param zat the amount in zatoshi.
    function giftCounted(uint32 causeId, bytes32 txid, uint32 index, uint64 zat, bytes32[] calldata proof)
        external
        view
        returns (bool)
    {
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(txid, index, zat))));
        return MerkleProof.verifyCalldata(proof, _causes[causeId].giftsRoot, leaf);
    }

    /// @notice The typed message a counter signs to settle a challenge.
    function countDigest(uint32 causeId, Tally calldata t) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(COUNT_TYPEHASH, causeId, t.height, t.heldZat, t.gifts, t.root, t.passRoot))
        );
    }

    function withdrawBond() external nonReentrant {
        uint256 amount = bondOwed[msg.sender];
        require(amount > 0, "nothing to take out");
        bondOwed[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "could not send the bond");
    }

    // ----------------------------------------------------------------------------------------
    // Inside
    // ----------------------------------------------------------------------------------------

    function _cause(uint32 causeId) internal view returns (Cause storage c) {
        c = _causes[causeId];
        require(c.keyHash != bytes32(0), "no such cause");
    }

    function _accept(uint64 postId, uint32 causeId, Tally memory t) internal {
        Cause storage c = _causes[causeId];
        c.waitingPost = 0;
        c.lastHeight = t.height;
        c.gifts = t.gifts;
        c.giftsRoot = t.root;
        c.passRoot = t.passRoot;
        if (t.passRoot != bytes32(0)) passRootAccepted[causeId][t.passRoot] = true;
        // The match follows the highest balance ever held. A cause that moves a coin out and
        // back in holds no more than before, so it unlocks nothing new.
        if (t.heldZat > c.peakHeld) c.peakHeld = t.heldZat;
        emit CountFinal(postId, causeId, t);
        _settle(causeId);
    }

    function _settle(uint32 causeId) internal {
        Cause storage c = _causes[causeId];
        uint128 open = unlocked(causeId);
        if (open > c.paid) {
            uint128 amount = open - c.paid;
            c.paid = open;
            matchToken.safeTransfer(c.payout, amount);
            emit MatchPaid(causeId, c.payout, amount, open);
        }
    }

    function _checkCounters(bytes32 digest, bytes[] calldata signatures) internal view {
        require(signatures.length >= quorum, "not enough counters signed");
        address last = address(0);
        for (uint256 i = 0; i < signatures.length; i++) {
            address signer = ECDSA.recover(digest, signatures[i]);
            require(isCounter[signer], "signed by someone who is not a counter");
            require(signer > last, "sort the signatures by signer, each counter once");
            last = signer;
        }
    }
}
