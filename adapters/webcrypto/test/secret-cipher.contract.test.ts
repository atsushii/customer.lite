// SPDX-License-Identifier: AGPL-3.0-only
import { describeSecretCipher, describeSigner } from "@customer-lite/testing-contracts";
import { createSecretCipher, webCryptoSigner } from "../src/index";

describeSecretCipher("Node", createSecretCipher);
describeSigner("Node", webCryptoSigner);
