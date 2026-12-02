// 画面に入れる HTML は、すべて DOMPurify を通す
import DOMPurify from 'dompurify';

export const sanitize = (html: string): string => DOMPurify.sanitize(html);

// 図のラベル（LLM の出力を mermaid が解析したもの）を、文字として描くための文字列にする。
// <br> だけを残して DOMPurify を通し、<br> を改行に替えて、文字だけを取り出す
export function labelText(raw: string): string {
  const tpl = document.createElement('template');
  tpl.innerHTML = DOMPurify.sanitize(raw, { ALLOWED_TAGS: ['br'], ALLOWED_ATTR: [] });
  tpl.content.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return (tpl.content.textContent || '').trim();
}
