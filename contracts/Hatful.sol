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
        uint128 locked; // match locked by sponsors
        uint128 paid; // match already paid to the cause
        uint64 peakHeld; // highest balance the cause was seen to hold, in zatoshi
        uint64 lastHeight; // Zcash block of the last accepted count
        uint32 gifts; // gifts in the last accepted count
        bytes32 giftsRoot; // Merkle root of the gifts in the last accepted count
        uint64 waitingPost; // id of the count that is not settled yet (0 = none)
    }

    struct Post {
        uint32 causeId;
        uint64 height; // Zcash block the count was taken at
        uint64 heldZat; // balance held at that block, in zatoshi
        uint32 gifts; // number of gifts received up to that block
        bytes32 root; // Merkle root of those gifts
        address poster;
        address challenger;
        uint64 postedAt;
        uint64 challengedAt;
        Status status;
    }

    bytes32 public constant COUNT_TYPEHASH =
        keccak256("Count(uint32 causeId,uint64 height,uint64 heldZat,uint32 gifts,bytes32 root)");
    bytes32 public constant REJECT_TYPEHASH = keccak256("Reject(uint64 postId)");

    /// @notice The match token. It must have 8 decimals, like ZEC, so one unit matches one zatoshi.
    IERC20 public immutable matchToken;
    address public immutable organizer;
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
    /// @notice Bond money a person can take out with `withdrawBond`.
    mapping(address => uint256) public bondOwed;

    event CauseAdded(uint32 indexed causeId, string name, bytes32 keyHash, address payout, address zSigner);
    event MatchLocked(uint32 indexed causeId, address indexed sponsor, uint256 amount, uint256 lockedTotal);
    event CountPosted(
        uint64 indexed postId, uint32 indexed causeId, uint64 height, uint64 heldZat, uint32 gifts, bytes32 root, address poster
    );
    event CountChallenged(uint64 indexed postId, address challenger);
    event CountFinal(uint64 indexed postId, uint32 indexed causeId, uint64 height, uint64 heldZat, uint32 gifts, bytes32 root);
    event CountRejected(uint64 indexed postId, address challenger);
    event CountVoid(uint64 indexed postId);
    event MatchPaid(uint32 indexed causeId, address indexed to, uint256 amount, uint256 paidTotal);
    event Refunded(uint32 indexed causeId, address indexed sponsor, uint256 amount);
    event PayoutChanged(uint32 indexed causeId, address payout, bool byZcashSignature);

    constructor(
        address token,
        uint64 closeHeight_,
        uint64 postDeadline_,
        uint32 challengeWindow_,
        uint32 resolveWindow_,
        uint256 bond_,
        address[] memory counters_,
        uint8 quorum_
    ) EIP712("Hatful", "1") {
        require(IERC20Metadata(token).decimals() == 8, "match token must have 8 decimals");
        require(postDeadline_ > block.timestamp, "deadline is in the past");
        require(quorum_ > 0 && quorum_ <= counters_.length, "bad quorum");
        matchToken = IERC20(token);
        organizer = msg.sender;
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
        matchToken.safeTransferFrom(msg.sender, address(this), amount);
        contributed[causeId][msg.sender] += amount;
        c.locked += amount;
        emit MatchLocked(causeId, msg.sender, amount, c.locked);
        _settle(causeId);
    }

    // ----------------------------------------------------------------------------------------
    // Counts
    // ----------------------------------------------------------------------------------------

    /// @notice Anyone posts a count of one cause's gifts, with the bond.
    /// @param height Zcash block the count was taken at.
    /// @param heldZat balance the cause held at that block, in zatoshi.
    /// @param gifts number of gifts received up to that block.
    /// @param root Merkle root of those gifts.
    function postCount(uint32 causeId, uint64 height, uint64 heldZat, uint32 gifts, bytes32 root)
        external
        payable
        returns (uint64 postId)
    {
        Cause storage c = _cause(causeId);
        require(msg.value == bond, "send the exact bond");
        require(block.timestamp <= postDeadline, "the round is over");
        require(height <= closeHeight, "after the close of the round");
        require(height > c.lastHeight, "an older count is already accepted");
        require(c.waitingPost == 0, "another count is not settled yet");
        postId = ++postTotal;
        _posts[postId] = Post({
            causeId: causeId,
            height: height,
            heldZat: heldZat,
            gifts: gifts,
            root: root,
            poster: msg.sender,
            challenger: address(0),
            postedAt: uint64(block.timestamp),
            challengedAt: 0,
            status: Status.Waiting
        });
        c.waitingPost = postId;
        emit CountPosted(postId, causeId, height, heldZat, gifts, root, msg.sender);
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
        _accept(postId, p.causeId, p.height, p.heldZat, p.gifts, p.root);
    }

    /// @notice The counters settle a challenge by signing the count they found at that block.
    ///         If it equals the post, the poster wins both bonds. If not, the challenger does.
    ///         The count the counters signed is accepted either way.
    /// @param signatures at least `quorum` counter signatures, sorted by signer address.
    function resolve(uint64 postId, uint64 heldZat, uint32 gifts, bytes32 root, bytes[] calldata signatures)
        external
        nonReentrant
    {
        Post storage p = _posts[postId];
        require(p.status == Status.Challenged, "this count is not challenged");
        bytes32 structHash = keccak256(abi.encode(COUNT_TYPEHASH, p.causeId, p.height, heldZat, gifts, root));
        _checkCounters(_hashTypedDataV4(structHash), signatures);
        if (heldZat == p.heldZat && gifts == p.gifts && root == p.root) {
            p.status = Status.Final;
            bondOwed[p.poster] += 2 * bond;
        } else {
            p.status = Status.Rejected;
            bondOwed[p.challenger] += 2 * bond;
            emit CountRejected(postId, p.challenger);
        }
        _accept(postId, p.causeId, p.height, heldZat, gifts, root);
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

    /// @notice Match that gifts have unlocked so far for a cause.
    function unlocked(uint32 causeId) public view returns (uint128) {
        Cause storage c = _causes[causeId];
        return c.peakHeld < c.locked ? uint128(c.peakHeld) : c.locked;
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
    function countDigest(uint32 causeId, uint64 height, uint64 heldZat, uint32 gifts, bytes32 root)
        external
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(COUNT_TYPEHASH, causeId, height, heldZat, gifts, root)));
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

    function _accept(uint64 postId, uint32 causeId, uint64 height, uint64 heldZat, uint32 gifts, bytes32 root)
        internal
    {
        Cause storage c = _causes[causeId];
        c.waitingPost = 0;
        c.lastHeight = height;
        c.gifts = gifts;
        c.giftsRoot = root;
        // The match follows the highest balance ever held. A cause that moves a coin out and
        // back in holds no more than before, so it unlocks nothing new.
        if (heldZat > c.peakHeld) c.peakHeld = heldZat;
        emit CountFinal(postId, causeId, height, heldZat, gifts, root);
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
