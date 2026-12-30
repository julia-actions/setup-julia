import * as crypto from 'crypto'
import * as fs from 'fs'
import { pipeline } from 'stream/promises'

import * as semver from 'semver'

// The key from https://julialang.org/assets/juliareleases.asc, converted to PEM.
// Its fingerprint is 64B779A570972FFF7BFC2B54EAD471E1A1F2C10A.
const JULIA_RELEASE_KEY = `-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEA3pgmLiqe7i0d9OBIo+YW
D1x4ZdBbjrDr1gSSWpfPUmEadK+4sbsZKLQrTHkCwY495/7AxUWDkU+x4pdAMpae
fCeGSJxybrZqRJtlfwIo8i3K5nhlyUIghd6ycxck4K+zAF8M6auyrZiZV2UMxlJJ
7JzbPT8yxZvNar3IabJltWRPKTs8/sDiLZTex522aXZkMET0ZKeV/hXj6k+CAnIv
2TfPEpKhOYB0rcT71G5vFZYOAiem6Uxux513Wul9Qlgmv+fmdD8LE4R4qWdWL/0p
8ZuVdwZiOS4qkGxEshns0bPesGwTiKNlU6qesrxgrfOVzRhrJrh/i+vZRM3TfEsU
MDzfK0tjgaHFopRmm5f0bXyMyix9ej5q3wLrjcwPkxhac7aBTGVbd4wi9AljSQCz
Pb3f73r7obk5cl2fSY22KZREBctHvvSB71wrGAdTCj5i/GZW1akSdJ4k7Hwg7PPh
9nTtpnf8eSSTwWOfJ5PsBZ0xJlf7DVl+X+gq2VHxXhppl6EaXW6HbcdKe862IvZA
uoVGEvsH37DXgJM98FkPWzj0a1lIGscD5Z/AlUHJ5UBd+zYhB4LYP8RehzhNeSJF
UesfiX665ox7JYV+WC70SwGAhVD5m6/O7VXRZAmn8IrU4efK72N2Xhf1h3VLqpq7
cHhUUYyAmt6kALwAofeEIrsCAwEAAQ==
-----END PUBLIC KEY-----`

// Older releases are unsigned, or signed with a previous key that was compromised.
const SIGNED_RELEASES = '>=1.10.12 <1.11.0-0 || >=1.11.10 <1.12.0-0 || >=1.12.7 <1.13.0-0 || >=1.13.0-rc2'

/**
 * @returns Whether the given release must have a signature from the current release key.
 */
export function isSignedRelease(version: string): boolean {
    return semver.satisfies(version, SIGNED_RELEASES, { includePrerelease: true })
}

/**
 * Check a detached OpenPGP signature. Only the signature format used for Julia binaries is supported.
 * The format is described in https://www.rfc-editor.org/rfc/rfc9580.html#section-5.2.3
 *
 * @throws If the signature is malformed or does not match the file.
 */
export async function verifySignature(file: string, armoredSignature: string, publicKey: string = JULIA_RELEASE_KEY): Promise<void> {
    const armor = /-----BEGIN PGP SIGNATURE-----\r?\n(?:.+\r?\n)*\r?\n([A-Za-z0-9+/=\r\n]+?)\r?\n=[A-Za-z0-9+/]{4}\r?\n-----END PGP SIGNATURE-----/.exec(armoredSignature)
    const packet = Buffer.from(armor?.[1] ?? '', 'base64')

    // A signature packet with a two-byte length
    if (packet.length < 3 || packet[0] != 0xc2 || packet[1] < 192 || packet[1] > 223) {
        throw new Error('Unsupported or malformed signature.')
    }
    const body = packet.subarray(3)
    const bodyLength = ((packet[1] - 192) << 8) + packet[2] + 192

    // Version 4, binary document, RSA, SHA-256
    if (body.length != bodyLength || !body.subarray(0, 4).equals(Buffer.from([4, 0, 1, 8]))) {
        throw new Error('Unsupported or malformed signature.')
    }

    const hashedLength = 6 + body.readUInt16BE(4)
    const unhashedLength = body.readUInt16BE(hashedLength)
    // Skip the first two bytes of the hash and the bit length of the signature value
    const signature = body.subarray(hashedLength + 2 + unhashedLength + 4)

    const trailer = Buffer.from([4, 0xff, 0, 0, 0, 0])
    trailer.writeUInt32BE(hashedLength, 2)

    const verifier = crypto.createVerify('sha256')
    await pipeline(fs.createReadStream(file), verifier, { end: false })
    verifier.update(body.subarray(0, hashedLength))
    verifier.update(trailer)

    // Leading zero bytes are dropped from the signature value, but the verifier needs them
    const key = crypto.createPublicKey(publicKey)
    const keyLength = key.asymmetricKeyDetails!.modulusLength! / 8
    const paddedSignature = Buffer.concat([Buffer.alloc(Math.max(0, keyLength - signature.length)), signature])
    if (!verifier.verify(key, paddedSignature)) {
        throw new Error('The signature does not match the Julia release signing key.')
    }
}
