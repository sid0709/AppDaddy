/**
 * A small renderer: views return escaped markup, and `morph` patches the live
 * document to match it. Elements stay in place between samples, which is what
 * lets CSS transitions (the dial needle, the trace, the nav pill) run.
 */

/** Markup that is already escaped. */
export class Html {
  readonly markup: string;

  constructor(markup: string) {
    this.markup = markup;
  }
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function interpolate(value: unknown): string {
  if (value instanceof Html) return value.markup;
  if (Array.isArray(value)) return value.map(interpolate).join("");
  if (value === null || value === undefined || typeof value === "boolean") return "";
  return String(value).replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

/** A boolean attribute such as `checked` or `disabled`. */
export const flag = (name: string, on: boolean): Html => new Html(on ? ` ${name}` : "");

/** Template tag: every interpolated value is escaped unless it is `Html`. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let markup = strings[0];
  values.forEach((value, index) => {
    markup += interpolate(value) + strings[index + 1];
  });
  return new Html(markup);
}

/** Elements for which `frozen` answers true are left as they are on screen. */
export type Frozen = (element: Element) => boolean;

export function morph(root: Element, content: Html, frozen?: Frozen): void {
  const template = document.createElement("template");
  template.innerHTML = content.markup;
  removeIndentation(template.content);
  patchChildren(root, template.content, frozen);
}

/** Line breaks between tags are source layout, not spaces to render. */
function removeIndentation(fragment: DocumentFragment): void {
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  const blank: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue ?? "";
    if (text.includes("\n") && text.trim() === "") blank.push(node);
  }
  for (const node of blank) node.parentNode?.removeChild(node);
}

function keyOf(node: Node): string | null {
  return node instanceof Element ? node.getAttribute("data-key") : null;
}

function compatible(current: Node, next: Node): boolean {
  if (current.nodeType !== next.nodeType) return false;
  if (current instanceof Element && next instanceof Element) {
    return (
      current.localName === next.localName &&
      current.namespaceURI === next.namespaceURI &&
      keyOf(current) === keyOf(next)
    );
  }
  return true;
}

function patchChildren(parent: Node, desired: Node, frozen?: Frozen): void {
  const keyed = new Map<string, Node>();
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    const key = keyOf(node);
    if (key !== null) keyed.set(key, node);
  }

  let current: Node | null = parent.firstChild;
  let next: Node | null = desired.firstChild;
  while (next) {
    const following = next.nextSibling;
    const key = keyOf(next);
    let match: Node | null = null;
    if (key !== null) {
      const found = keyed.get(key);
      if (found && compatible(found, next)) {
        match = found;
        keyed.delete(key);
      }
    } else if (current && compatible(current, next)) {
      match = current;
    } else if (current?.nextSibling && compatible(current.nextSibling, next)) {
      // The element in front of the match has gone.
      const stale = current;
      match = current.nextSibling;
      current = match;
      parent.removeChild(stale);
    }

    if (match) {
      if (match === current) current = current.nextSibling;
      else parent.insertBefore(match, current);
      patch(match, next, frozen);
    } else {
      parent.insertBefore(next, current);
    }
    next = following;
  }
  while (current) {
    const following = current.nextSibling;
    parent.removeChild(current);
    current = following;
  }
}

function patch(node: Node, desired: Node, frozen?: Frozen): void {
  if (!(node instanceof Element) || !(desired instanceof Element)) {
    if (node.nodeValue !== desired.nodeValue) node.nodeValue = desired.nodeValue;
    return;
  }
  if (frozen?.(node)) return;
  for (const name of node.getAttributeNames()) {
    if (!desired.hasAttribute(name)) node.removeAttribute(name);
  }
  for (const name of desired.getAttributeNames()) {
    const value = desired.getAttribute(name) ?? "";
    if (name === "d" && !supportsPathProperty && desired.hasAttribute("data-tween")) {
      tweenPath(node, value, desired);
    } else if (node.getAttribute(name) !== value) {
      node.setAttribute(name, value);
    }
  }
  if (node instanceof HTMLInputElement) {
    if (node.type === "checkbox") {
      node.checked = desired.hasAttribute("checked");
    } else {
      const value = desired.getAttribute("value") ?? "";
      if (node.value !== value) node.value = value;
    }
  }
  patchChildren(node, desired, frozen);
}

// Chromium animates a path through the CSS `d` property. WebKit has no such
// property, so there the same motion is interpolated on the attribute.
const supportsPathProperty =
  typeof CSS !== "undefined" && CSS.supports("d", 'path("M0 0")');

const NUMBER = /-?\d+(?:\.\d+)?/g;
const tweens = new WeakMap<Element, { target: string; frame: number }>();

function tweenPath(element: Element, target: string, settings: Element): void {
  const running = tweens.get(element);
  if (running?.target === target) return;
  if (running) cancelAnimationFrame(running.frame);

  const start = element.getAttribute("d") ?? "";
  const from = start.match(NUMBER)?.map(Number) ?? [];
  const to = target.match(NUMBER)?.map(Number) ?? [];
  const sameShape =
    from.length === to.length && start.replace(NUMBER, "#") === target.replace(NUMBER, "#");
  const still = document.hidden || document.documentElement.classList.contains("calm");
  if (!sameShape || start === target || still) {
    tweens.delete(element);
    element.setAttribute("d", target);
    return;
  }

  const parts = target.split(NUMBER);
  const duration = Number(settings.getAttribute("data-tween"));
  const ease = easing(settings.getAttribute("data-ease"));
  const began = performance.now();
  const step = (now: number) => {
    const progress = Math.min(1, Math.max(0, (now - began) / duration));
    const weight = ease(progress);
    let path = parts[0];
    for (let index = 0; index < to.length; index++) {
      path += (from[index] + (to[index] - from[index]) * weight).toFixed(1) + parts[index + 1];
    }
    element.setAttribute("d", progress < 1 ? path : target);
    if (progress < 1) tweens.set(element, { target, frame: requestAnimationFrame(step) });
  };
  tweens.set(element, { target, frame: requestAnimationFrame(step) });
}

/** A CSS `cubic-bezier(x1, y1, x2, y2)` curve, or linear without one. */
function easing(curve: string | null): (t: number) => number {
  if (!curve) return (t) => t;
  const [x1, y1, x2, y2] = curve.split(",").map(Number);
  const at = (s: number, a: number, b: number) =>
    3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s;
  return (t) => {
    let low = 0;
    let high = 1;
    for (let round = 0; round < 24; round++) {
      const middle = (low + high) / 2;
      if (at(middle, x1, x2) < t) low = middle;
      else high = middle;
    }
    return at((low + high) / 2, y1, y2);
  };
}
