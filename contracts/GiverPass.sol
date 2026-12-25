// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {ISemaphoreVerifier} from "@semaphore-protocol/contracts/interfaces/ISemaphoreVerifier.sol";

/// @notice The parts of a Hatful round that a pass needs.
interface IRound {
    function passRootAccepted(uint32 causeId, bytes32 root) external view returns (bool);
    function causeCount() external view returns (uint32);
}

/// @title The giver's pass: "I gave", without saying which gift
/// @notice A giver puts a random number in the sealed note of a hidden gift. The count of the cause
///         holds a fingerprint of all these numbers. Later the giver makes a proof in the browser:
///         "one of the numbers in that fingerprint is mine". This contract checks the proof and
///         gives a pass to any address the giver names. Nobody learns which gift it was, not even
///         the people who count.
///
///         A pass cannot be sold or moved. Any other app on BNB Chain can ask `hasPass`, or read
///         the balance as with any other BEP-721 token.
///
///         What it cannot do: it cannot hide a giver among givers who are not there. If a cause has
///         three passes, a guess is right one time in three. So it is wise to wait for more gifts.
contract GiverPass is ERC721 {
    using Strings for uint256;

    struct Pass {
        uint32 causeId;
        uint64 givenAt;
    }

    IRound public immutable round;
    ISemaphoreVerifier public immutable verifier;

    uint256 public total;
    mapping(uint256 => Pass) public passes;
    /// @notice cause => mark of a used number. One gift gives one pass.
    mapping(uint32 => mapping(uint256 => bool)) public used;
    /// @notice cause => address => it holds a giver's pass for that cause
    mapping(uint32 => mapping(address => bool)) public hasPass;

    event PassGiven(uint32 indexed causeId, address indexed holder, uint256 passId, uint256 mark);
    /// @notice ERC-5192: this token can never move.
    event Locked(uint256 tokenId);

    constructor(IRound round_, ISemaphoreVerifier verifier_) ERC721("Hatful giver's pass", "GAVE") {
        round = round_;
        verifier = verifier_;
    }

    /// @notice The subject of the proof. It ties a proof to this round and this cause.
    function scopeOf(uint32 causeId) public view returns (uint256) {
        return _small(abi.encode("Hatful giver's pass", block.chainid, address(round), causeId));
    }

    /// @notice The message of the proof. It ties a proof to one holder, so nobody can steal it.
    function messageOf(address holder) public pure returns (uint256) {
        return _small(abi.encode(holder));
    }

    /// @notice Anyone may hand the proof in. The giver needs no BNB and no fee.
    /// @param holder the address that gets the pass
    /// @param depth how many steps the fingerprint of the passes has (1 to 32)
    /// @param root a fingerprint of passes from a count that this round accepted
    /// @param mark a number that shows if the same gift asks for a second pass
    /// @param points the proof itself
    function claim(uint32 causeId, address holder, uint256 depth, uint256 root, uint256 mark, uint256[8] calldata points)
        external
        returns (uint256 passId)
    {
        require(holder != address(0), "the holder is missing");
        require(!hasPass[causeId][holder], "this address already holds a pass for this cause");
        require(!used[causeId][mark], "this gift already gave a pass");
        require(round.passRootAccepted(causeId, bytes32(root)), "no accepted count has these passes");
        require(
            verifier.verifyProof(
                [points[0], points[1]],
                [[points[2], points[3]], [points[4], points[5]]],
                [points[6], points[7]],
                [root, mark, messageOf(holder), scopeOf(causeId)],
                depth
            ),
            "the proof is not right"
        );
        used[causeId][mark] = true;
        hasPass[causeId][holder] = true;
        passId = ++total;
        passes[passId] = Pass({causeId: causeId, givenAt: uint64(block.timestamp)});
        _mint(holder, passId);
        emit PassGiven(causeId, holder, passId, mark);
        emit Locked(passId);
    }

    /// @notice ERC-5192. A pass never moves.
    function locked(uint256 passId) external view returns (bool) {
        _requireOwned(passId);
        return true;
    }

    function supportsInterface(bytes4 id) public view override returns (bool) {
        return id == 0xb45a3c0e || super.supportsInterface(id); // 0xb45a3c0e is ERC-5192
    }

    function _update(address to, uint256 passId, address auth) internal override returns (address) {
        require(_ownerOf(passId) == address(0), "a giver's pass cannot move");
        return super._update(to, passId, auth);
    }

    /// @notice The picture and the words of a pass. They stand on the chain itself.
    function tokenURI(uint256 passId) public view override returns (string memory) {
        _requireOwned(passId);
        string memory cause = uint256(passes[passId].causeId).toString();
        string memory art = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#0F3B2E"/>',
            '<path d="M80 216c0-76 52-128 120-128s120 52 120 128" fill="none" stroke="#C8962E" stroke-width="22"/>',
            '<path d="M52 216h296" stroke="#C8962E" stroke-width="22" stroke-linecap="round"/><circle cx="200" cy="262" r="20" fill="#F4EFE3"/>',
            '<text x="200" y="330" font-family="Arial,sans-serif" font-size="30" font-weight="700" fill="#F4EFE3" text-anchor="middle">I gave. Not named.</text>',
            '<text x="200" y="366" font-family="Arial,sans-serif" font-size="20" fill="#E3BB62" text-anchor="middle">Cause ', cause, "</text></svg>"
        );
        return string.concat(
            "data:application/json;base64,",
            Base64.encode(bytes(string.concat(
                '{"name":"Hatful giver\'s pass ', passId.toString(),
                '","description":"The holder gave a hidden gift to cause ', cause,
                ' of a Hatful round. Nobody can see which gift. The pass cannot be moved.","image":"data:image/svg+xml;base64,',
                Base64.encode(bytes(art)), '"}'
            )))
        );
    }

    /// @dev A hash that fits in the numbers a proof can use.
    function _small(bytes memory data) private pure returns (uint256) {
        return uint256(keccak256(data)) >> 8;
    }
}
