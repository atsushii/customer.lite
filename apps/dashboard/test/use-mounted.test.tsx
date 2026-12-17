// SPDX-License-Identifier: AGPL-3.0-only
import { render } from "@testing-library/react";
import { startTransition, useEffect, useState } from "react";
import { afterEach, expect, it } from "vitest";
import { useMounted } from "../src/ui/use-mounted";

const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
afterEach(() => {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

it("says unmounted as soon as the component's DOM is gone, before the commit's passive effects run", async () => {
  let mounted: () => boolean = () => {
    throw new Error("not rendered");
  };
  function Form() {
    mounted = useMounted();
    return <p>form</p>;
  }
  let leave: () => void = () => {};
  // Whether the passive effects of the commit that removed the form have run.
  let effectsRan = false;
  function Page() {
    const [shown, setShown] = useState(true);
    // The router renders a navigation as a transition, whose passive effects React runs in a
    // later task than the commit that removed the page: an answer can land in between. This
    // test reads the flag in that gap, and checks that it did.
    leave = () => startTransition(() => setShown(false));
    useEffect(() => {
      if (!shown) effectsRan = true;
    }, [shown]);
    return shown ? <Form /> : <p>elsewhere</p>;
  }
  const { container } = render(<Page />);
  expect(mounted()).toBe(true);

  // Outside act(), so React schedules the transition as the browser would.
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  const atRemoval = new Promise<{ mounted: boolean; effectsRan: boolean }>((resolve) => {
    const observer = new MutationObserver(() => {
      if (container.textContent !== "elsewhere") return;
      observer.disconnect();
      resolve({ mounted: mounted(), effectsRan });
    });
    observer.observe(container, { childList: true, subtree: true, characterData: true });
  });
  leave();
  expect(await atRemoval).toEqual({ mounted: false, effectsRan: false });
});
