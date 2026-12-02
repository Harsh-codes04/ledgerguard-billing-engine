let activeSigningSession = null;
let registrationPromise = null;

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return window.btoa(binary);
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function makeKeyId() {
  const random = window.crypto.getRandomValues(new Uint8Array(8));
  return `lgk_${bytesToHex(random)}`;
}

function makeNonce() {
  const random = window.crypto.getRandomValues(new Uint8Array(12));
  return bytesToHex(random);
}

export function clearPayloadSigningKey() {
  activeSigningSession = null;
  registrationPromise = null;
}

export async function ensurePayloadSigningKey(registerCallback) {
  if (typeof window === "undefined" || !window.crypto?.subtle) return null;
  if (activeSigningSession) return activeSigningSession;
  if (registrationPromise) return registrationPromise;

  registrationPromise = (async () => {
    const keyPair = await window.crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      false,
      ["sign", "verify"]
    );

    const spkiBuffer = await window.crypto.subtle.exportKey("spki", keyPair.publicKey);
    const keyId = makeKeyId();
    const publicKeySpkiBase64 = bytesToBase64(new Uint8Array(spkiBuffer));
    await registerCallback({ keyId, publicKeySpkiBase64 });

    activeSigningSession = {
      keyId,
      privateKey: keyPair.privateKey,
    };
    return activeSigningSession;
  })().finally(() => {
    registrationPromise = null;
  });

  return registrationPromise;
}

export async function signRequestPayload({ method, pathname, serializedBody = "" }) {
  if (registrationPromise) {
    await registrationPromise.catch(() => null);
  }
  if (!activeSigningSession || !window.crypto?.subtle) return {};

  const timestamp = String(Date.now());
  const nonce = makeNonce();
  const bodyBytes = new TextEncoder().encode(serializedBody || "");
  const bodyDigest = await window.crypto.subtle.digest("SHA-256", bodyBytes);
  const bodyHashHex = bytesToHex(new Uint8Array(bodyDigest));
  const canonical = `${method.toUpperCase()}:${pathname}:${timestamp}:${nonce}:${bodyHashHex}`;

  const signatureBuffer = await window.crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    activeSigningSession.privateKey,
    new TextEncoder().encode(canonical)
  );

  return {
    "X-Payload-Signature": bytesToBase64(new Uint8Array(signatureBuffer)),
    "X-Payload-Timestamp": timestamp,
    "X-Payload-Nonce": nonce,
    "X-Payload-Key-Id": activeSigningSession.keyId,
  };
}
