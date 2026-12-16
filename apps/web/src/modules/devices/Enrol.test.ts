import { describe, expect, it } from "vitest";
import { installCommand } from "./Enrol";

const code = {
  code: "ABCDE-FGHJK",
  expiresAt: "2026-12-15T12:00:00.000Z",
  pin: null,
  tlsPort: null,
};

describe("installCommand", () => {
  it("pins the server's HTTPS port and key when it has them", () => {
    expect(
      installCommand("http://10.144.68.30:3000", {
        ...code,
        pin: "sha256//abc=",
        tlsPort: 3443,
      }),
    ).toContain(
      "--server https://10.144.68.30:3443 --code ABCDE-FGHJK --pin 'sha256//abc='",
    );
  });

  it("falls back to the app's own address over plain HTTP, said out loud", () => {
    expect(installCommand("http://10.144.68.30:3000/", code)).toContain(
      "--server http://10.144.68.30:3000 --code ABCDE-FGHJK --allow-http",
    );
  });
});

describe("installCommand with an agent login", () => {
  const key =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIH7ju3ZeB4ANCoC0NKdj1cv4WDNtzV/AOxWgp1YGJe8C agent@bazzite";

  it("adds the key, quoted, and the source address", () => {
    expect(
      installCommand("http://10.144.68.30:3000", code, {
        key: ` ${key} `,
        from: "10.144.167.228",
      }),
    ).toMatch(
      new RegExp(
        ` --agent-key '${key.replace(/[+/]/g, "\\$&")}' --agent-from 10\\.144\\.167\\.228$`,
      ),
    );
  });

  it("leaves out a key that could break the shell line", () => {
    for (const bad of [
      "ssh-ed25519 AAAA x'; rm -rf /",
      "not a key",
      "ssh-ed25519 AAAA\nssh-ed25519 BBBB",
    ]) {
      expect(
        installCommand("http://10.144.68.30:3000", code, {
          key: bad,
          from: "",
        }),
      ).not.toContain("--agent-key");
    }
  });

  it("leaves out the login when the source is not an address", () => {
    expect(
      installCommand("http://10.144.68.30:3000", code, {
        key,
        from: "10.0.0.1; reboot",
      }),
    ).not.toContain("--agent-key");
  });
});
