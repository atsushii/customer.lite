// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { parseInt8, postgresClientConfig, type TransactionIsolation } from "../src/index";

const config = (url: string) => postgresClientConfig("DATABASE_URL", url, "serializable");

function refusal(url: string): string {
  try {
    config(url);
  } catch (error) {
    const message = (error as Error).message;
    expect(message).toContain("DATABASE_URL");
    expect(message).not.toContain(url);
    expect(message).not.toContain("s3cret");
    return message;
  }
  throw new Error("expected a refusal");
}

describe("postgresClientConfig", () => {
  it("sets the connection's default transaction isolation when it starts", () => {
    const options = (isolation: TransactionIsolation) =>
      postgresClientConfig("DATABASE_URL", "postgres://app@localhost/cl", isolation).options;
    expect(options("serializable")).toBe("-c default_transaction_isolation=serializable");
    expect(options("read committed")).toBe("-c default_transaction_isolation=read\\ committed");
  });

  it("reads the server, role, password, and database from the URL", () => {
    expect(
      config("postgres://app%40x:s3cret%2F@db.example.com:6543/cl%20db?sslmode=verify-full"),
    ).toMatchObject({
      host: "db.example.com",
      port: 6543,
      user: "app@x",
      password: "s3cret/",
      database: "cl db",
      ssl: { rejectUnauthorized: true },
    });
  });

  it("requires sslmode=verify-full for a host that is not local", () => {
    expect(refusal("postgres://app:s3cret@db.example.com/cl")).toMatch(/sslmode=verify-full/);
    for (const mode of ["disable", "allow", "prefer", "require", "verify-ca"]) {
      expect(refusal(`postgres://app:s3cret@db.example.com/cl?sslmode=${mode}`)).toMatch(
        /sslmode=verify-full/,
      );
    }
    expect(refusal("postgres://app:s3cret@10.0.0.5/cl?sslmode=require")).toMatch(
      /sslmode=verify-full/,
    );
  });

  it.each(["localhost", "127.0.0.1", "127.1.2.3", "[::1]"])(
    "allows plain connections to the loopback host %s",
    (host) => {
      expect(config(`postgresql://app:s3cret@${host}:5432/cl`)).toMatchObject({
        host: host.replace(/^\[|\]$/g, ""),
        ssl: false,
      });
      expect(config(`postgres://app:s3cret@${host}/cl?sslmode=disable`)).toMatchObject({
        ssl: false,
      });
      expect(config(`postgres://app:s3cret@${host}/cl?sslmode=verify-full`)).toMatchObject({
        ssl: { rejectUnauthorized: true },
      });
    },
  );

  it("allows a plain connection to a compose service only with an explicit sslmode=disable", () => {
    expect(config("postgres://app:s3cret@postgres/cl?sslmode=disable")).toMatchObject({
      host: "postgres",
      ssl: false,
    });
    expect(config("postgres://app:s3cret@db-1/cl?sslmode=verify-full")).toMatchObject({
      ssl: { rejectUnauthorized: true },
    });
    expect(refusal("postgres://app:s3cret@postgres/cl")).toMatch(/sslmode=verify-full/);
    // A resolver reads this as 10.0.0.5: not a service name.
    expect(refusal("postgres://app:s3cret@0x0a000005/cl?sslmode=disable")).toMatch(
      /sslmode=verify-full/,
    );
  });

  it("refuses a weaker sslmode even to a local host", () => {
    expect(refusal("postgres://app:s3cret@localhost/cl?sslmode=require")).toMatch(/sslmode/);
  });

  it("refuses query parameters it does not read, such as one that moves the host", () => {
    expect(
      refusal("postgres://app:s3cret@localhost/cl?host=db.example.com&sslmode=disable"),
    ).toMatch(/query parameter/);
    expect(
      refusal("postgres://app:s3cret@db.example.com/cl?sslmode=verify-full&options=-c%20x%3Dy"),
    ).toMatch(/query parameter/);
  });

  it("refuses a value that is not a postgres URL, without echoing it", () => {
    expect(refusal("mysql://app:s3cret@localhost/cl")).toMatch(/postgres/);
    expect(refusal("app:s3cret@localhost")).toMatch(/postgres/);
    expect(refusal("postgres:///cl?password=s3cret")).toMatch(/host|query parameter/);
  });

  it("parses int8 as a number", () => {
    expect(config("postgres://localhost/cl").types?.getTypeParser(20, "text")).toBe(parseInt8);
    expect(parseInt8("9007199254740991")).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseInt8("-42")).toBe(-42);
  });

  it("refuses an int8 that a number cannot hold exactly", () => {
    expect(() => parseInt8("9007199254740992")).toThrow(RangeError);
    expect(() => parseInt8("-9007199254740992")).toThrow(RangeError);
  });
});
