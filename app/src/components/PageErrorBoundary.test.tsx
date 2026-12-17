import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { PageErrorBoundary } from "./PageErrorBoundary";

// No DOM in these tests: the boundary is driven through its own methods and its output read as React elements.

function texts(node: ReactNode): string[] {
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (isValidElement(node)) return texts((node.props as { children?: ReactNode }).children);
  return [];
}

function find(node: ReactNode, test: (e: ReactElement) => boolean): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, test);
      if (hit) return hit;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (test(node)) return node;
  return find((node.props as { children?: ReactNode }).children, test);
}

function boundary() {
  const page = <p>pagina</p>;
  const b = new PageErrorBoundary({ children: page });
  // setState outside React: apply the update at once, as React would on the next render.
  b.setState = ((update: unknown) => {
    const next = typeof update === "function" ? update(b.state, b.props) : update;
    b.state = { ...b.state, ...next };
  }) as typeof b.setState;
  return { b, page };
}

describe("PageErrorBoundary (A0)", () => {
  it("shows the page while nothing fails", () => {
    const { b, page } = boundary();
    const out = b.render() as ReactElement<{ children: ReactNode }>;
    expect(out.props.children).toBe(page);
  });

  it("shows the problem with «Riprova» and the error text, then remounts the page", () => {
    const { b, page } = boundary();
    b.state = { ...b.state, ...PageErrorBoundary.getDerivedStateFromError(new TypeError("x is null")) };
    const failed = b.render();
    const words = texts(failed).join(" ");
    expect(words).toContain("Questa pagina ha avuto un problema");
    expect(words).toContain("x is null");
    const retry = find(failed, (e) => e.type === "button");
    expect(texts(retry)).toEqual(["Riprova"]);
    const before = (boundary().b.render() as ReactElement).key;
    (retry!.props as { onClick: () => void }).onClick();
    const again = b.render() as ReactElement<{ children: ReactNode }>;
    expect(again.props.children).toBe(page);
    expect(again.key).not.toBe(before);   // a new key: the page starts from scratch
  });

  it("turns anything thrown into an error and logs it", () => {
    expect(PageErrorBoundary.getDerivedStateFromError("boom").error?.message).toBe("boom");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    new PageErrorBoundary({ children: null }).componentDidCatch(new Error("e"), { componentStack: "" });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
