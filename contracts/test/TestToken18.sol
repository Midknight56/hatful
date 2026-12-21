// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Only for tests: a token with 18 decimals, which Hatful must refuse.
contract TestToken18 is ERC20 {
    constructor() ERC20("Test 18", "T18") {}
}
