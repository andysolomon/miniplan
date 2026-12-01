# Notices

miniplan follows the behaviour of [Postplan](https://www.npmjs.com/package/postplan)
(`postplan@0.0.6`). Its server and CLI source, published in the npm package
under the MIT license, is the behavioural spec for this project
(see `docs/adr/0001-wire-compatible-with-the-postplan-cli.md`). Code in this
repository that is ported from it stays under these terms:

```
MIT License

Copyright (c) 2026 t3dotgg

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
```

The infra modules under `infra/` and the helper scripts under `scripts/` start
from [andysolomon/kind-app-template](https://github.com/andysolomon/kind-app-template).
