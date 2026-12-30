import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { isSignedRelease, verifySignature } from '../src/signature'

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()

function sign(content: string): string {
    // Version 4, binary document, RSA, SHA-256, with no hashed or unhashed subpackets
    const hashed = Buffer.from([4, 0, 1, 8, 0, 0])
    const trailer = Buffer.from([4, 0xff, 0, 0, 0, hashed.length])
    const signature = crypto.sign('sha256', Buffer.concat([Buffer.from(content), hashed, trailer]), privateKey)
    const body = Buffer.concat([hashed, Buffer.from([0, 0, 0, 0, 8, 0]), signature])
    const length = body.length - 192
    const packet = Buffer.concat([Buffer.from([0xc2, (length >> 8) + 192, length & 0xff]), body])
    return `-----BEGIN PGP SIGNATURE-----\n\n${packet.toString('base64')}\n=AAAA\n-----END PGP SIGNATURE-----\n`
}

describe('signature tests', () => {
    let dir: string
    let file: string

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signature'))
        file = path.join(dir, 'file')
        fs.writeFileSync(file, 'julia')
    })

    afterEach(() => {
        fs.rmSync(dir, { recursive: true })
    })

    it('Accepts only a matching signature from the expected key', async () => {
        await expect(verifySignature(file, sign('julia'), publicPem)).resolves.toBeUndefined()
        await expect(verifySignature(file, sign('other'), publicPem)).rejects.toThrow('does not match')
        await expect(verifySignature(file, sign('julia'))).rejects.toThrow('does not match')
    })

    it('Rejects malformed signatures', async () => {
        for (const signature of ['', '<html></html>', sign('julia').replace('\n\nw', '\n\nA')]) {
            await expect(verifySignature(file, signature, publicPem)).rejects.toThrow('malformed')
        }
    })

    it('Knows which releases must be signed', () => {
        for (const version of ['1.10.12', '1.12.7', '1.13.0-rc2', '1.13.0', '1.14.0-alpha1', '2.0.0']) {
            expect(isSignedRelease(version)).toBe(true)
        }
        for (const version of ['1.6.7', '1.10.11', '1.11.9', '1.12.6', '1.13.0-rc1']) {
            expect(isSignedRelease(version)).toBe(false)
        }
    })
})
