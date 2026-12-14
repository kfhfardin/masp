import { expect, it } from "vitest"
import { isLoopbackHost, isLoopbackUrl } from "../src/defaults.js"

it("treats localhost, ::1 with or without brackets and the whole 127.0.0.0/8 block as this machine", () => {
  for (const name of ["localhost", "LOCALHOST", "127.0.0.1", "127.1.2.3", "127.255.255.255", "::1", "[::1]"]) expect(isLoopbackHost(name)).toBe(true)
  for (const url of ["http://127.0.0.1:8787", "http://localhost:4000/x", "http://[::1]:8787", "https://127.0.0.2"]) expect(isLoopbackUrl(url)).toBe(true)
})

it("refuses every other name, a look-alike and an unparsable URL", () => {
  for (const name of ["0.0.0.0", "192.168.1.5", "127.0.0.256", "127.0.0", "127.0.0.1.example.com", "localhost.example.com", "::", "", undefined]) expect(isLoopbackHost(name)).toBe(false)
  for (const url of ["http://example.com", "http://127.0.0.1.nip.io", "not a url", undefined]) expect(isLoopbackUrl(url)).toBe(false)
})
