// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Check a message that a Zcash wallet signed
/// @notice A Zcash wallet signs a text message the same way Bitcoin wallets do: the text gets a
///         fixed prefix, it is hashed twice with SHA-256, and the result is signed with a
///         secp256k1 key. BNB Chain has SHA-256 and signer recovery built in, so a contract can
///         find the signer by itself. No watcher and no oracle is needed.
library ZcashMessage {
    bytes internal constant PREFIX = "Zcash Signed Message:\n";

    error MessageTooLong();
    error BadSignature();

    /// @notice The 32 bytes that the wallet really signs for `message`.
    function digest(bytes memory message) internal pure returns (bytes32) {
        // Lengths are written as one byte. That holds for texts shorter than 253 bytes.
        if (message.length >= 253) revert MessageTooLong();
        bytes32 first = sha256(abi.encodePacked(uint8(PREFIX.length), PREFIX, uint8(message.length), message));
        return sha256(abi.encodePacked(first));
    }

    /// @notice The signer of `message`, as the address form of the signing key.
    /// @param signature 65 bytes: one header byte (27 to 34), then r, then s.
    function recover(bytes memory message, bytes memory signature) internal pure returns (address signer) {
        if (signature.length != 65) revert BadSignature();
        uint8 header = uint8(signature[0]);
        if (header < 27 || header > 34) revert BadSignature();
        // Headers 27 to 30 mean an uncompressed key and 31 to 34 a compressed key. The low two
        // bits say which of the possible keys signed. Only 0 and 1 can happen on this curve.
        uint8 which = (header - 27) & 3;
        if (which > 1) revert BadSignature();
        bytes32 r;
        bytes32 s;
        assembly {
            r := mload(add(signature, 33))
            s := mload(add(signature, 65))
        }
        signer = ecrecover(digest(message), 27 + which, r, s);
        if (signer == address(0)) revert BadSignature();
    }
}
