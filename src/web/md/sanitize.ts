// 画面に入れる HTML は、すべて DOMPurify を通す
import DOMPurify from 'dompurify';

export const sanitize = (html: string): string => DOMPurify.sanitize(html);
