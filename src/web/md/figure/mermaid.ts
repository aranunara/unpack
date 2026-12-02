// mermaid の読み込みと、描く・記法を受け取るの2つの呼び出し（docs/rewrite/design.md の 5.3）。
// mermaid の設定は全体で1つなので、呼び出しを1列に並べ、毎回の直前に設定し直す
type MermaidApi = (typeof import('mermaid'))['default'];

// 記法を受け取るためだけのレイアウトの名前。flowchart はレイアウトに解析結果（LayoutData）を渡すので、それを受け取る
const CAPTURE = 'unpack-capture';

// 画面の色（style.css の :root）に合わせる。mermaid のテーマの変数は CSS の変数を受けないので、値を写す
const THEME = {
  fontFamily: '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", "Meiryo", sans-serif',
  fontSize: '15px',
  background: '#fffefb',
  primaryColor: '#fffefb',
  primaryBorderColor: '#8a7f70',
  primaryTextColor: '#1f1b16',
  secondaryColor: '#f4f1ea',
  tertiaryColor: '#f6f4ef',
  lineColor: '#6f665a',
  textColor: '#1f1b16',
  clusterBkg: '#f6f4ef',
  clusterBorder: '#c9c1b4',
  edgeLabelBackground: '#fffefb',
  actorBkg: '#fffefb',
  actorBorder: '#8a7f70',
  actorTextColor: '#1f1b16',
  signalColor: '#5e554a',
  signalTextColor: '#1f1b16',
  noteBkgColor: '#f7e7a0',
};

const config = (layout: string) => ({
  startOnLoad: false,
  securityLevel: 'strict' as const,
  theme: 'base' as const,
  themeVariables: THEME,
  // themeVariables.fontSize だけでは flowchart のラベルが大きくならなかったので、全体の fontSize も渡す
  fontSize: 15,
  layout,
  // 図を枠の幅まで縮めない。縮めると横長の図の文字が 5〜8px になった（枠が拡大縮小を受け持つ）
  flowchart: { useMaxWidth: false, htmlLabels: true, nodeSpacing: 40, rankSpacing: 48, padding: 12, wrappingWidth: 220 },
  // シーケンス図の wrap は付けない。空白の無い日本語の文を、語の途中で「-」を入れて折り返した
  sequence: { useMaxWidth: false, actorFontSize: 15, messageFontSize: 15, noteFontSize: 14, width: 170 },
});

let captured: unknown = null;
let loading: Promise<MermaidApi> | null = null;
let chain: Promise<unknown> = Promise.resolve();
let seq = 0;

function load(): Promise<MermaidApi> {
  loading ??= import('mermaid').then((m) => {
    m.default.registerLayoutLoaders([
      {
        name: CAPTURE,
        loader: async () => ({
          render: async (data) => {
            captured = data;
          },
        }),
      },
    ]);
    return m.default;
  });
  return loading;
}

function queued<T>(fn: (m: MermaidApi) => Promise<T>): Promise<T> {
  const p = chain.then(load).then(fn);
  chain = p.catch(() => undefined);
  return p;
}

const nextId = (): string => `fg${++seq}`;

// 描けなかったときに mermaid が body に残す要素を消す
const cleanup = (id: string) => document.getElementById(`d${id}`)?.remove();

export function renderSvg(code: string): Promise<string> {
  return queued(async (m) => {
    const id = nextId();
    m.initialize(config('dagre'));
    try {
      return (await m.render(id, code)).svg;
    } finally {
      cleanup(id);
    }
  });
}

// 記法の種類と、flowchart なら解析結果を返す。flowchart 以外は data が null
export function captureLayout(code: string): Promise<{ type: string; data: unknown }> {
  return queued(async (m) => {
    m.initialize(config(CAPTURE));
    const parsed = await m.parse(code);
    const type = parsed ? parsed.diagramType : '';
    if (!type.startsWith('flowchart')) return { type, data: null };
    const id = nextId();
    captured = null;
    try {
      await m.render(id, code);
    } finally {
      cleanup(id);
    }
    const data = captured;
    captured = null;
    return { type, data };
  });
}
