import { parseTransform } from './transform';
import type { SvgNode } from './types';

interface SvgStyleRule {
  selector: string;
  declarations: Record<string, string>;
  specificity: number;
  order: number;
}

const parseDeclarations = (value: string): Record<string, string> => {
  const declarations: Record<string, string> = {};
  for (const declaration of value.split(';')) {
    const separator = declaration.indexOf(':');
    if (separator < 0) continue;
    const name = declaration.slice(0, separator).trim().toLowerCase();
    const propertyValue = declaration.slice(separator + 1).trim();
    if (name && propertyValue) declarations[name] = propertyValue;
  }
  return declarations;
};

const selectorSpecificity = (selector: string) => {
  let specificity = 0;
  if (selector.includes('#')) specificity += 100;
  specificity += (selector.match(/\./g) ?? []).length * 10;
  if (!selector.includes('*')) specificity += 1;
  return specificity;
};

const matchesSelector = (el: Element, selector: string) => {
  // SVG exports commonly use simple selectors or a final descendant selector.
  const simple = selector.trim().split(/\s+/).at(-1)?.replace(/^svg\|/i, '');
  if (!simple || simple.includes(':') || simple.includes('[')) return false;

  const id = el.getAttribute('id') ?? '';
  const classes = new Set((el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));
  const idMatch = simple.match(/#([\w:-]+)/);
  if (idMatch && idMatch[1] !== id) return false;
  for (const className of simple.matchAll(/\.([\w-]+)/g)) {
    if (!classes.has(className[1])) return false;
  }

  const tagName = simple.split(/[.#]/)[0];
  return !tagName || tagName === '*' || tagName.toLowerCase() === el.tagName.toLowerCase();
};

const parseStyleRules = (styleText: string): SvgStyleRule[] => {
  const rules: SvgStyleRule[] = [];
  const css = styleText.replace(/\/\*[\s\S]*?\*\//g, '');
  let order = 0;
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = parseDeclarations(match[2]);
    if (!Object.keys(declarations).length) continue;
    for (const selector of match[1].split(',')) {
      const normalizedSelector = selector.trim();
      if (!normalizedSelector) continue;
      rules.push({
        selector: normalizedSelector,
        declarations,
        specificity: selectorSpecificity(normalizedSelector),
        order: order++,
      });
    }
  }
  return rules;
};

const findTagEnd = (svg: string, start: number): number => {
  let quote = '';
  for (let index = start + 1; index < svg.length; index++) {
    const character = svg[index];
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return index;
    }
  }
  return -1;
};

const openElements = (svg: string): string[] => {
  const stack: string[] = [];
  let index = 0;
  while (index < svg.length) {
    if (svg[index] !== '<') {
      index++;
      continue;
    }

    if (svg.startsWith('<!--', index)) {
      const end = svg.indexOf('-->', index + 4);
      if (end < 0) break;
      index = end + 3;
      continue;
    }
    if (svg.startsWith('<![CDATA[', index)) {
      const end = svg.indexOf(']]>', index + 9);
      if (end < 0) break;
      index = end + 3;
      continue;
    }
    if (svg.startsWith('<?', index)) {
      const end = svg.indexOf('?>', index + 2);
      if (end < 0) break;
      index = end + 2;
      continue;
    }

    const end = findTagEnd(svg, index);
    if (end < 0) break;
    const tag = svg.slice(index, end + 1);
    const closing = tag.match(/^<\s*\/\s*([A-Za-z_][\w:.-]*)/);
    if (closing) {
      const matchingIndex = stack.lastIndexOf(closing[1]);
      if (matchingIndex >= 0) stack.splice(matchingIndex, 1);
    } else if (!/^<\s*!/.test(tag) && !/\/\s*>$/.test(tag)) {
      const opening = tag.match(/^<\s*([A-Za-z_][\w:.-]*)/);
      if (opening) stack.push(opening[1]);
    }
    index = end + 1;
  }
  return stack;
};

export const repairTruncatedSvg = (svg: string): string | null => {
  const incompleteTagStart = svg.lastIndexOf('<');
  if (incompleteTagStart < 0 || incompleteTagStart <= svg.lastIndexOf('>')) {
    return null;
  }

  const prefix = svg.slice(0, incompleteTagStart);
  if (!/<svg(?:\s|>)/i.test(prefix)) {
    return null;
  }

  const stack = openElements(prefix);
  if (!stack.some((name) => name.toLowerCase() === 'svg')) return null;

  // A truncated data URI can leave the last image tag open. Dropping that
  // incomplete tag preserves all complete artwork before it.
  return `${prefix}${stack.reverse().map((name) => `</${name}>`).join('')}`;
};

const elementToNode = (el: Element, styleRules: SvgStyleRule[]): SvgNode => {
  const attributes: Record<string, string> = {};
  for (const attr of Array.from(el.attributes)) {
    if (attr.name === 'transform') continue;
    attributes[attr.name] = attr.value;
  }

  // Presentation attributes are overridden by stylesheet rules and inline style,
  // matching the SVG cascade used by browsers.
  for (const rule of styleRules
    .filter((item) => matchesSelector(el, item.selector))
    .sort((a, b) => a.specificity - b.specificity || a.order - b.order)) {
    Object.assign(attributes, rule.declarations);
  }
  Object.assign(attributes, parseDeclarations(attributes.style ?? ''));

  const children: SvgNode[] = [];
  for (const child of Array.from(el.children)) {
    children.push(elementToNode(child, styleRules));
  }

  const node: SvgNode = {
    type: el.tagName,
    transform: parseTransform(el.getAttribute('transform')),
    attributes,
    children,
  };

  const directText = Array.from(el.childNodes)
    .filter((n) => n.nodeType === 3 /* Node.TEXT_NODE */)
    .map((n) => n.textContent ?? '')
    .join('')
    .trim();
  if (directText) node.text = directText;

  return node;
};

export const svgToJson = (svgString: string): SvgNode => {
  const normalizedSvg = repairTruncatedSvg(svgString) ?? svgString;
  const doc = new DOMParser().parseFromString(normalizedSvg, 'image/svg+xml');
  const error = doc.querySelector('parsererror');
  if (error) {
    throw new Error(
      'Failed to parse SVG: ' + (error.textContent ?? 'unknown error'),
    );
  }
  const root = doc.documentElement;
  if (!root) throw new Error('Failed to parse SVG: no root element');
  const styleText = Array.from(doc.getElementsByTagName('style'))
    .map((style) => style.textContent ?? '')
    .join('\n');
  return elementToNode(root, parseStyleRules(styleText));
};
