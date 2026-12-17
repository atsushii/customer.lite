// SPDX-License-Identifier: AGPL-3.0-only
import { createSecretCipher, webCryptoSigner } from "@customer-lite/adapter-webcrypto";
import { describeSecretCipher, describeSigner } from "@customer-lite/testing-contracts";

// The WebCrypto cipher and signer (ADR 0059) on workerd, as the api Worker runs them.
describeSecretCipher("workerd", createSecretCipher);
describeSigner("workerd", webCryptoSigner);
