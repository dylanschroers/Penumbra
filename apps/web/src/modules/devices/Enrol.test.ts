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
