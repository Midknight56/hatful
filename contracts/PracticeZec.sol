// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title Practice ZEC on BNB Chain
/// @notice A practice token with no value. It stands in for a ZEC token on BNB Chain so a
///         sponsor can lock a match on the practice network. Anyone may mint a small amount.
contract PracticeZec is ERC20 {
    uint256 public constant MAX_MINT = 10 * 1e8;

    constructor() ERC20("Practice ZEC on BNB Chain", "pZEC") {}

    /// @notice Same number of decimals as ZEC, so one unit here matches one zatoshi.
    function decimals() public pure override returns (uint8) {
        return 8;
    }

    function mint(address to, uint256 amount) external {
        require(amount <= MAX_MINT, "too much in one call");
        _mint(to, amount);
    }
}
