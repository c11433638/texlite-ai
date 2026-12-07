import { genUuid, parseHexToRGBA } from '@suika/common';
import { boxToRect, GeoPath, type IPathItem } from '@suika/geo';
import svgpath from 'svgpath';

import { type GraphicsAttrs } from '../../graphics';
import { type IPaint, PaintType } from '../../paint';
import { GraphicsType } from '../../type';
import { svgToJson } from './svg_to_json';
import { type Matrix, type SvgNode } from './types';

const multiplyTransform = (m1: Matrix, m2: Matrix): Matrix => [
  m1[0] * m2[0] + m1[2] * m2[1],
  m1[1] * m2[0] + m1[3] * m2[1],
  m1[0] * m2[2] + m1[2] * m2[3],
  m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
  m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
];

const translate = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];

const INHERITED_PAINT_ATTRIBUTES = [
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-opacity',
  'stroke-width',
  'color',
  'opacity',
] as const;

type InheritedPaintAttributes = Partial<
  Record<(typeof INHERITED_PAINT_ATTRIBUTES)[number], string>
>;

const inheritPaintAttributes = (
  parentAttributes: InheritedPaintAttributes,
  attributes: Record<string, string>,
): InheritedPaintAttributes => {
  const inheritedAttributes = { ...parentAttributes };

  for (const name of INHERITED_PAINT_ATTRIBUTES) {
    if (attributes[name] !== undefined) {
      inheritedAttributes[name] = attributes[name];
    }
  }

  return inheritedAttributes;
};

const numberAttr = (attrs: Record<string, string>, name: string) =>
  Number.parseFloat(attrs[name] ?? '0') || 0;

const CSS_COLOR_NAMES: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  gray: '#808080',
  grey: '#808080',
  orange: '#ffa500',
  purple: '#800080',
  transparent: '#00000000',
};

type ColorFallbacks = Map<string, string>;

const parseColor = (
  color: string | undefined,
  opacity = 1,
  colorFallbacks?: ColorFallbacks,
): IPaint[] => {
  if (!color) return [];
  color = color.trim().toLowerCase();
  if (color === 'none') return [];

  if (color === 'currentcolor') {
    color = '#000000';
  } else if (color.startsWith('url(#') && color.endsWith(')')) {
    color = colorFallbacks?.get(color.slice(5, -1)) ?? '';
  } else {
    color = CSS_COLOR_NAMES[color] ?? color;
  }

  const hex = color.startsWith('#') ? parseHexToRGBA(color) : null;
  if (hex) {
    return [
      {
        type: PaintType.Solid,
        attrs: { ...hex, a: hex.a * opacity },
      },
    ];
  }

  const match = color.match(
    /^rgba?\(\s*([\d.]+%?)[,\s]+\s*([\d.]+%?)[,\s]+\s*([\d.]+%?)(?:[,\s/]+\s*([\d.]+%?))?\s*\)$/i,
  );
  if (!match) return [];

  const channel = (value: string) =>
    value.endsWith('%')
      ? (Number.parseFloat(value) * 255) / 100
      : Number.parseFloat(value);
  const alpha = match[4]?.endsWith('%')
    ? Number.parseFloat(match[4]) / 100
    : Number(match[4] ?? 1);

  return [
    {
      type: PaintType.Solid,
      attrs: {
        // TODO: limit number range
        r: channel(match[1]),
        g: channel(match[2]),
        b: channel(match[3]),
        a: alpha * opacity,
      },
    },
  ];
};

const getPaintAttrs = (node: SvgNode, colorFallbacks?: ColorFallbacks) => {
  const { attributes } = node;
  const opacity =
    attributes.opacity === undefined ? 1 : numberAttr(attributes, 'opacity');
  const fillOpacity =
    attributes['fill-opacity'] === undefined
      ? 1
      : numberAttr(attributes, 'fill-opacity');
  const strokeOpacity =
    attributes['stroke-opacity'] === undefined
      ? 1
      : numberAttr(attributes, 'stroke-opacity');
  const stroke = parseColor(
    attributes.stroke,
    opacity * strokeOpacity,
    colorFallbacks,
  );

  return {
    // SVG fills shapes black by default. Lines are handled separately below.
    fill: parseColor(
      attributes.fill ?? '#000000',
      opacity * fillOpacity,
      colorFallbacks,
    ),
    stroke,
    // SVG defaults stroke-width to 1 when a stroke is present.
    strokeWidth:
      attributes['stroke-width'] === undefined && stroke.length > 0
        ? 1
        : numberAttr(attributes, 'stroke-width'),
  };
};

const makePathData = (d: string): IPathItem[] => {
  const pathData: IPathItem[] = [];
  let path: IPathItem | undefined;

  svgpath(d)
    .abs()
    .unshort()
    .unarc()
    .iterate((segment, _index, startX, startY) => {
      const command = segment[0].toUpperCase();
      const args = segment.slice(1) as number[];
      const addSegment = (
        x: number,
        y: number,
        incoming = { x: 0, y: 0 },
        outgoing = { x: 0, y: 0 },
      ) => {
        path?.segs.push({ point: { x, y }, in: incoming, out: outgoing });
      };

      if (command === 'M') {
        path = { segs: [], closed: false };
        pathData.push(path);
        addSegment(args[0], args[1]);
      } else if (command === 'L') {
        addSegment(args[0], args[1]);
      } else if (command === 'H') {
        addSegment(args[0], startY);
      } else if (command === 'V') {
        addSegment(startX, args[0]);
      } else if (command === 'C') {
        const previous = path?.segs.at(-1);
        if (previous) {
          previous.out = { x: args[0] - startX, y: args[1] - startY };
        }
        addSegment(args[4], args[5], {
          x: args[2] - args[4],
          y: args[3] - args[5],
        });
      } else if (command === 'Q') {
        const previous = path?.segs.at(-1);
        const [controlX, controlY, endX, endY] = args;
        if (previous) {
          previous.out = {
            x: ((controlX - startX) * 2) / 3,
            y: ((controlY - startY) * 2) / 3,
          };
        }
        addSegment(endX, endY, {
          x: ((controlX - endX) * 2) / 3,
          y: ((controlY - endY) * 2) / 3,
        });
      } else if (command === 'Z' && path) {
        path.closed = true;
      }
    });

  return pathData.filter((item) => item.segs.length > 0);
};

const normalizePath = (pathData: IPathItem[], transform: Matrix) => {
  const bbox = new GeoPath(pathData).getBbox();
  const bRect = boxToRect(bbox);

  for (const item of pathData) {
    for (const seg of item.segs) {
      seg.point.x -= bRect.x;
      seg.point.y -= bRect.y;
    }
  }

  return {
    pathData,
    width: bRect.width,
    height: bRect.height,
    transform: multiplyTransform(transform, translate(bRect.x, bRect.y)),
  };
};

const textContent = (node: SvgNode): string =>
  [node.text ?? '', ...node.children.map(textContent)].join('');

const imageSource = (value: string) => {
  const source = value.trim();
  if (!source.startsWith('data:') || !source.includes(';base64,')) {
    return source;
  }
  const separator = source.indexOf(';base64,') + ';base64,'.length;
  return `${source.slice(0, separator)}${source.slice(separator).replace(/\s/g, '')}`;
};

const toGraphicsAttrs = (
  node: SvgNode,
  transform: Matrix,
  colorFallbacks?: ColorFallbacks,
): GraphicsAttrs | null => {
  const { attributes } = node;
  const paintAttrs = getPaintAttrs(node, colorFallbacks);
  const base = {
    id: genUuid(),
    objectName: node.type,
    ...paintAttrs,
  };

  switch (node.type.toLowerCase()) {
    case 'rect': {
      const x = numberAttr(attributes, 'x');
      const y = numberAttr(attributes, 'y');
      return {
        ...base,
        type: GraphicsType.Rect,
        width: numberAttr(attributes, 'width'),
        height: numberAttr(attributes, 'height'),
        cornerRadius: numberAttr(attributes, 'rx'),
        transform: multiplyTransform(transform, translate(x, y)),
      };
    }
    case 'circle':
    case 'ellipse': {
      const rx =
        node.type.toLowerCase() === 'circle'
          ? numberAttr(attributes, 'r')
          : numberAttr(attributes, 'rx');
      const ry =
        node.type.toLowerCase() === 'circle'
          ? rx
          : numberAttr(attributes, 'ry');
      return {
        ...base,
        type: GraphicsType.Ellipse,
        width: rx * 2,
        height: ry * 2,
        transform: multiplyTransform(
          transform,
          translate(
            numberAttr(attributes, 'cx') - rx,
            numberAttr(attributes, 'cy') - ry,
          ),
        ),
      };
    }
    case 'line': {
      const x1 = numberAttr(attributes, 'x1');
      const y1 = numberAttr(attributes, 'y1');
      const dx = numberAttr(attributes, 'x2') - x1;
      const dy = numberAttr(attributes, 'y2') - y1;
      const length = Math.hypot(dx, dy);
      if (!length) return null;
      return {
        ...base,
        type: GraphicsType.Line,
        fill: [],
        width: length,
        height: 0,
        transform: multiplyTransform(transform, [
          dx / length,
          dy / length,
          -dy / length,
          dx / length,
          x1,
          y1,
        ]),
      };
    }
    case 'polyline':
    case 'polygon': {
      const values = (
        attributes.points?.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ??
        []
      ).map(Number);
      if (values.length < 4) return null;
      const pathData: IPathItem[] = [
        {
          closed: node.type.toLowerCase() === 'polygon',
          segs: values.reduce<IPathItem['segs']>((segs, value, index) => {
            if (index % 2 === 0 && values[index + 1] !== undefined) {
              segs.push({
                point: { x: value, y: values[index + 1] },
                in: { x: 0, y: 0 },
                out: { x: 0, y: 0 },
              });
            }
            return segs;
          }, []),
        },
      ];
      return {
        ...base,
        type: GraphicsType.Path,
        ...normalizePath(pathData, transform),
      };
    }
    case 'path': {
      const d = attributes.d;
      if (!d) return null;
      const pathData = makePathData(d);
      if (!pathData.length) return null;
      return {
        ...base,
        type: GraphicsType.Path,
        ...normalizePath(pathData, transform),
      };
    }
    case 'image': {
      const source = attributes.href ?? attributes['xlink:href'];
      const width = numberAttr(attributes, 'width');
      const height = numberAttr(attributes, 'height');
      if (!source || width <= 0 || height <= 0) return null;
      return {
        ...base,
        type: GraphicsType.Rect,
        fill: [
          {
            type: PaintType.Image,
            attrs: {
              src: imageSource(source),
              opacity: attributes.opacity === undefined
                ? 1
                : numberAttr(attributes, 'opacity'),
            },
          },
        ],
        stroke: [],
        width,
        height,
        transform: multiplyTransform(
          transform,
          translate(numberAttr(attributes, 'x'), numberAttr(attributes, 'y')),
        ),
      };
    }
    case 'text': {
      const fontSize = numberAttr(attributes, 'font-size') || 16;
      return {
        ...base,
        type: GraphicsType.Text,
        content: textContent(node),
        fontSize,
        fontFamily: attributes['font-family'] ?? 'Arial',
        width: numberAttr(attributes, 'width') || 80,
        height: numberAttr(attributes, 'height') || fontSize,
        transform: multiplyTransform(
          transform,
          translate(
            numberAttr(attributes, 'x'),
            numberAttr(attributes, 'y') - fontSize,
          ),
        ),
      } as GraphicsAttrs;
    }
    default:
      return null;
  }
};

const NON_RENDERING_NODES = new Set([
  'defs',
  'clippath',
  'mask',
  'marker',
  'pattern',
  'filter',
  'lineargradient',
  'radialgradient',
  'metadata',
  'title',
  'desc',
  'style',
  'script',
  'symbol',
]);

const indexNodes = (node: SvgNode, nodes: Map<string, SvgNode>) => {
  const id = node.attributes.id;
  if (id) nodes.set(id, node);
  for (const child of node.children) indexNodes(child, nodes);
};

const getColorFallbacks = (nodes: Map<string, SvgNode>): ColorFallbacks => {
  const fallbacks: ColorFallbacks = new Map();
  for (const [id, node] of nodes) {
    const type = node.type.toLowerCase();
    if (type !== 'lineargradient' && type !== 'radialgradient') continue;
    const stop = node.children.find((child) => child.type.toLowerCase() === 'stop');
    const color = stop?.attributes['stop-color'];
    if (color && color !== 'none') fallbacks.set(id, color);
  }
  return fallbacks;
};

const collectLeafGraphics = (
  node: SvgNode,
  parentTransform: Matrix,
  graphics: GraphicsAttrs[],
  parentPaintAttributes: InheritedPaintAttributes = {},
  definitions = new Map<string, SvgNode>(),
  colorFallbacks: ColorFallbacks = new Map(),
  fromDefinition = false,
) => {
  const nodeType = node.type.toLowerCase();
  if (!fromDefinition && NON_RENDERING_NODES.has(nodeType)) return;
  if (
    node.attributes.display === 'none' ||
    node.attributes.visibility === 'hidden' ||
    node.attributes.opacity === '0'
  ) {
    return;
  }

  if (nodeType === 'use') {
    const href = node.attributes.href ?? node.attributes['xlink:href'];
    const referenced = href?.startsWith('#')
      ? definitions.get(href.slice(1))
      : undefined;
    if (!referenced) return;

    const referencedNode: SvgNode = {
      ...referenced,
      attributes: { ...referenced.attributes, ...node.attributes },
    };
    const useTransform = multiplyTransform(
      node.transform,
      translate(numberAttr(node.attributes, 'x'), numberAttr(node.attributes, 'y')),
    );
    collectLeafGraphics(
      referencedNode,
      multiplyTransform(parentTransform, useTransform),
      graphics,
      parentPaintAttributes,
      definitions,
      colorFallbacks,
      true,
    );
    return;
  }

  const transform = multiplyTransform(parentTransform, node.transform);
  const paintAttributes = inheritPaintAttributes(
    parentPaintAttributes,
    node.attributes,
  );

  // Text elements can contain tspans; Suika keeps them as one editable text item.
  if (nodeType === 'text') {
    const attrs = toGraphicsAttrs(
      {
        ...node,
        attributes: { ...paintAttributes, ...node.attributes },
      },
      transform,
      colorFallbacks,
    );
    if (attrs) graphics.push(attrs);
    return;
  }

  if (node.children.length) {
    for (const child of node.children) {
      collectLeafGraphics(
        child,
        transform,
        graphics,
        paintAttributes,
        definitions,
        colorFallbacks,
        fromDefinition,
      );
    }
    return;
  }

  const attrs = toGraphicsAttrs(
    {
      ...node,
      attributes: { ...paintAttributes, ...node.attributes },
    },
    transform,
    colorFallbacks,
  );
  if (attrs) graphics.push(attrs);
};

export const svgStrToSuikaData = (content: string): GraphicsAttrs[] => {
  const svgNode = svgToJson(content);
  const graphics: GraphicsAttrs[] = [];
  const definitions = new Map<string, SvgNode>();
  indexNodes(svgNode, definitions);
  const colorFallbacks = getColorFallbacks(definitions);

  collectLeafGraphics(
    svgNode,
    [1, 0, 0, 1, 0, 0],
    graphics,
    {},
    definitions,
    colorFallbacks,
  );

  return graphics;
};
