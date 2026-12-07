# Third-party notices

## TeXlyre/codemirror-lang-bib

TexLite's internal BibTeX CodeMirror language module derives from
[TeXlyre/codemirror-lang-bib](https://github.com/TeXlyre/codemirror-lang-bib)
by Fares Abawi. The derived files retain the upstream MIT notice.

Copyright (c) 2025 Fares Abawi

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Suika and the embedded SVG editor

[F-star/suika](https://github.com/F-star/suika) is distributed under the
[MIT license](vendor/suika/LICENSE). The adapted sources and the build
instructions are in [vendor/suika](vendor/suika/TEXLITE.md). The editor uses
[Skia PathKit](https://skia.googlesource.com/skia/+/main/modules/pathkit/)
under the [BSD 3-Clause license](vendor/suika/packages/pathkit/LICENSE).
Notices for packages bundled into the editor are collected in
[THIRD_PARTY_LICENSES.txt](src/client/public/suika/THIRD_PARTY_LICENSES.txt).

The bundled [Smiley Sans](https://github.com/atelier-anchor/smiley-sans)
and [Source Han Sans](https://github.com/adobe-fonts/source-han-sans) fonts
remain under the SIL Open Font License 1.1. Their notices are included in
[the SVG editor's font directory](src/client/public/suika/font_files/).

## PDF.js resources

The PDF viewer uses [Mozilla PDF.js](https://github.com/mozilla/pdf.js).
Redistributed character maps and standard font files carry their accompanying
licenses in [src/client/public/pdfjs](src/client/public/pdfjs/).
