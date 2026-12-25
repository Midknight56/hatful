// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Only for tests: a token with any number of decimals, that can keep a part of each payment.
contract TestToken is ERC20 {
    uint8 private immutable _places;
    uint256 private immutable _keepsPerTenThousand;

    constructor(uint8 places, uint256 keepsPerTenThousand) ERC20("Test", "TST") {
        _places = places;
        _keepsPerTenThousand = keepsPerTenThousand;
    }

    function decimals() public view override returns (uint8) {
        return _places;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 amount) internal override {
        uint256 kept = from == address(0) ? 0 : (amount * _keepsPerTenThousand) / 10000;
        if (kept > 0) super._update(from, address(0), kept);
        super._update(from, to, amount - kept);
    }
}
