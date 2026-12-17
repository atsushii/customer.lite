// SPDX-License-Identifier: AGPL-3.0-only
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LoadingState } from "../src/ui/states";

describe("view states", () => {
  it("announces loading politely", () => {
    render(<LoadingState label="Loading workflows" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading workflows…");
  });
});
