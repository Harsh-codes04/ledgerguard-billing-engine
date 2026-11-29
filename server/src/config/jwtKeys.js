import { createPrivateKey, createPublicKey } from "node:crypto";

export const JWT_ISSUER = "ledgerguard-api";
export const JWT_AUDIENCE = "ledgerguard-client";

function readPem(environmentName) {
  let configured = process.env[environmentName]?.trim();
  if (!configured) {
    throw new Error(`Set ${environmentName} in the server environment.`);
  }

  configured = configured.replace(/^export\s+/i, "");
  configured = configured.replace(new RegExp(`^${environmentName}\\s*=\\s*`), "");
  configured = configured.replace(/^(["'])([\s\S]*)\1$/, "$2").trim();
  configured = configured.replace(/\\n/g, "\n");

  let pem = configured;
  if (!pem.includes("-----BEGIN ")) {
    const base64 = configured.replace(/\s/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      throw new Error(`${environmentName} must be a complete PEM key or base64-encoded PEM key.`);
    }
    pem = Buffer.from(base64, "base64").toString("utf8");
  }

  pem = pem.replace(/\r\n/g, "\n").trim();
  const header = pem.match(/-----BEGIN ([A-Z0-9 ]+ KEY)-----/);
  if (!header || !pem.includes(`-----END ${header[1]}-----`)) {
    throw new Error(
      `${environmentName} is incomplete. Copy the full key value from the key generator, without truncating it.`
    );
  }
  return pem;
}

function parseConfiguredKey(environmentName, pem, parse) {
  try {
    return parse(pem);
  } catch (error) {
    const reason = error.code || "invalid key format";
    throw new Error(
      `${environmentName} could not be read (${reason}). Replace it with a complete key from the generator.`
    );
  }
}

export function getJwtPrivateKey() {
  return readPem("JWT_PRIVATE_KEY_BASE64");
}

export function getJwtPublicKey() {
  return readPem("JWT_PUBLIC_KEY_BASE64");
}

export function validateJwtKeyPair() {
  const privateKey = parseConfiguredKey("JWT_PRIVATE_KEY_BASE64", getJwtPrivateKey(), createPrivateKey);
  const publicKey = parseConfiguredKey("JWT_PUBLIC_KEY_BASE64", getJwtPublicKey(), createPublicKey);
  const derivedPublicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const configuredPublicKey = publicKey.export({ type: "spki", format: "der" });

  if (!derivedPublicKey.equals(configuredPublicKey)) {
    throw new Error("JWT_PRIVATE_KEY_BASE64 and JWT_PUBLIC_KEY_BASE64 do not belong to the same key pair.");
  }
}
