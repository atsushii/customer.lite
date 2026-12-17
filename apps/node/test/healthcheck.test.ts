// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { commandOf, healthPortsOf, HTTP_SERVICES_OF } from "../src/healthcheck";
import { SERVICES_OF } from "../src/services";

// The image's HEALTHCHECK (ADR 0079, decision 24) asks `/healthz` of the HTTP services the
// container's command runs, and of none for a command without one.
describe("the image's health check", () => {
  it("knows the HTTP services of every command the image runs", () => {
    expect(Object.keys(HTTP_SERVICES_OF).sort()).toEqual(Object.keys(SERVICES_OF).sort());
    for (const [command, services] of Object.entries(SERVICES_OF)) {
      expect(HTTP_SERVICES_OF[command], command).toEqual(
        services.filter((service) => service === "api" || service === "tracker"),
      );
    }
  });

  it("finds the command of the process that runs cli.js", () => {
    expect(
      commandOf([
        ["/sbin/docker-init", "--", "node", "/app/apps/node/dist/cli.js", "all"],
        ["node", "/app/apps/node/dist/healthcheck.js"],
      ]),
    ).toBe("all");
    expect(commandOf([["node", "dist/cli.js", "delivery"]])).toBe("delivery");
    expect(commandOf([["node", "/app/apps/node/dist/healthcheck.js"]])).toBeNull();
    expect(commandOf([["node", "/app/apps/node/dist/cli.js"]])).toBeNull();
  });

  it("asks api's port, PORT or 3000, tracker's, TRACKER_PORT or 3001, and none for delivery and scheduler", () => {
    expect(healthPortsOf("all", {})).toEqual([3000, 3001]);
    expect(healthPortsOf("tracker", { TRACKER_PORT: "8081" })).toEqual([8081]);
    expect(healthPortsOf("api", { PORT: "8080" })).toEqual([8080]);
    expect(healthPortsOf("delivery", { PORT: "8080" })).toEqual([]);
    expect(healthPortsOf("scheduler", {})).toEqual([]);
    expect(healthPortsOf("migrate", {})).toBeNull();
    expect(healthPortsOf("toString", {})).toBeNull();
  });
});
