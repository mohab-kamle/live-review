// A CSS selector that names one element the same way on every screen, so a pointer on a phone and a
// pointer on a laptop land on the same thing. It prefers what a person would also use to find the
// element (an id, a test id, a role and its accessible name) and falls back to a path of
// nth-of-type steps from the nearest element that has one.

const UNIQUE_ATTRIBUTES = ['data-testid', 'aria-label', 'name'] as const;
/** Ids React makes up (`:r1:`, `«r1»`) change between renders, so they never anchor a selector. */
const GENERATED_ID = /^[:«]|[:»]$|^\d/;
const MAX_ATTRIBUTE_LENGTH = 80;

function isUnique(root: ParentNode, selector: string, element: Element): boolean {
  try {
    const matches = root.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === element;
  } catch {
    return false;
  }
}

const quote = (value: string) => `"${value.replace(/["\\]/g, '\\$&')}"`;

/** A selector for the element by itself, without its ancestors, if one is unique in the document. */
function ownSelector(element: Element, root: ParentNode): string | undefined {
  const id = element.getAttribute('id');
  if (id && !GENERATED_ID.test(id)) {
    const byId = `[id=${quote(id)}]`;
    if (isUnique(root, byId, element)) return byId;
  }
  const tag = element.localName;
  for (const attribute of UNIQUE_ATTRIBUTES) {
    const value = element.getAttribute(attribute);
    if (!value || value.length > MAX_ATTRIBUTE_LENGTH) continue;
    const byAttribute = `${tag}[${attribute}=${quote(value)}]`;
    if (isUnique(root, byAttribute, element)) return byAttribute;
  }
  const role = element.getAttribute('role');
  const label = element.getAttribute('aria-label');
  if (role && label && label.length <= MAX_ATTRIBUTE_LENGTH) {
    const byRole = `[role=${quote(role)}][aria-label=${quote(label)}]`;
    if (isUnique(root, byRole, element)) return byRole;
  }
  return undefined;
}

function nthOfType(element: Element): string {
  const tag = element.localName;
  let index = 1;
  for (
    let sibling = element.previousElementSibling;
    sibling;
    sibling = sibling.previousElementSibling
  ) {
    if (sibling.localName === tag) index += 1;
  }
  return `${tag}:nth-of-type(${index})`;
}

/** A selector that matches this element and no other in the element's document. */
export function selectorFor(element: Element): string {
  const root = element.ownerDocument;
  const steps: string[] = [];
  for (let current: Element | null = element; current; current = current.parentElement) {
    const own = ownSelector(current, root);
    if (own) {
      steps.unshift(own);
      return steps.join(' > ');
    }
    if (current === root.documentElement) {
      steps.unshift('html');
      break;
    }
    steps.unshift(nthOfType(current));
  }
  return steps.join(' > ');
}

/** The element a selector names, or null when it names nothing (or more than one thing). */
export function elementFor(selector: string, root: ParentNode = document): Element | null {
  try {
    const matches = root.querySelectorAll(selector);
    return matches.length === 1 ? (matches[0] ?? null) : null;
  } catch {
    return null;
  }
}

/** The element's visible words, squeezed and cut to the length a comment keeps. */
export function snippetOf(element: Element, maxLength: number): string {
  const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}
