/**
 * 运行时界面双语层。
 *
 * 为什么不用常规 i18n：OpenSEO 的界面文案全部硬编码在 472 个组件里，
 * 抽 key 改造量在千条级别，且会与上游仓库严重分叉。
 *
 * 这里只做一件事：把已经渲染到 DOM 上的英文文本替换成中文。
 *
 * 安全性要点（非常重要）：
 * 1. 只改 Text.nodeValue 和元素属性，**绝不增删或包裹任何 DOM 节点**。
 *    __root.tsx 里记录过 Google Translate 因为把文本包成 <font> 而导致
 *    React removeChild/insertBefore 崩溃；只改文本内容不改变树结构，不会触发。
 * 2. React 重新渲染时，它比对的虚拟 DOM 仍是英文，认为文本没变化，
 *    因此不会覆盖我们写入的中文——这是本方案能稳定工作的前提。
 * 3. 若某处文案确实变化了，React 会写入新的英文，MutationObserver 捕获后再翻译。
 * 4. 切换回英文时，用缓存的原文精确还原。
 */

export type Lang = "zh" | "en";

const ATTRS = ["placeholder", "title", "aria-label", "alt"] as const;

/** 这些标签整棵子树都不是界面文案，跳过。 */
const SKIP_SUBTREE = new Set(["SCRIPT", "STYLE", "KBD", "SAMP"]);

/**
 * 这些标签里的文本是代码或用户输入，不能动；
 * 但它们自身的 placeholder / title 仍然要翻译，所以只跳过文本，不跳过属性。
 */
const SKIP_TEXT_ONLY = new Set(["CODE", "PRE", "TEXTAREA", "INPUT"]);

/** 显式跳过整棵子树。 */
const SKIP_ATTR = "data-no-i18n";

/** 译文中的变量占位符，与词表 key 中的写法一致。 */
const PLACEHOLDER = /\{\{\s*[\w.]+\s*\}\}|\{[\w.]+\}|%[sd@]/g;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type Pattern = {
  re: RegExp;
  /** 译文模板，占位符按捕获组顺序回填。 */
  tpl: string;
};

export type Translator = {
  start(): void;
  stop(): void;
  /** 立即全量翻译一次（首次挂载用）。 */
  runNow(): void;
};

export function createTranslator(
  dict: Record<string, string>,
  getLang: () => Lang,
): Translator {
  /**
   * 用 WeakMap 存原文：节点被 React 卸载后能自动回收，
   * 否则长时间使用会一直持有已移除节点的引用。
   */
  const textOriginals = new WeakMap<Text, string>();
  const attrOriginals = new WeakMap<Element, Map<string, string>>();
  /** 所有已产出的译文，用于识别「已翻译」避免反复处理。 */
  const produced = new Set<string>();

  // 含占位符的 key 编译成模式，用于匹配 "5 keywords" 这类带数据的文本。
  const patterns: Pattern[] = [];
  for (const [en, zh] of Object.entries(dict)) {
    PLACEHOLDER.lastIndex = 0;
    if (!PLACEHOLDER.test(en)) continue;
    PLACEHOLDER.lastIndex = 0;
    const parts: string[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = PLACEHOLDER.exec(en))) {
      parts.push(escapeRe(en.slice(last, m.index)));
      parts.push("(.+?)");
      last = m.index + m[0].length;
    }
    parts.push(escapeRe(en.slice(last)));
    try {
      patterns.push({ re: new RegExp("^" + parts.join("") + "$"), tpl: zh });
    } catch {
      /* 忽略无法编译的 key */
    }
  }

  function fill(tpl: string, vals: string[]): string {
    let i = 0;
    return tpl.replace(PLACEHOLDER, () => vals[i++] ?? "");
  }

  function lookup(core: string): string | null {
    const exact = dict[core];
    if (exact) return exact;
    if (patterns.length === 0) return null;
    // 只在文本较短时跑模式匹配，避免对长段数据做无谓正则。
    if (core.length > 120) return null;
    for (const p of patterns) {
      const m = core.match(p.re);
      if (m) return fill(p.tpl, m.slice(1));
    }
    return null;
  }

  /** 是否禁止翻译该节点的文本内容。 */
  function textBlocked(node: Node): boolean {
    let el: Node | null = node.nodeType === 1 ? node : node.parentNode;
    let depth = 0;
    while (el && depth < 8) {
      if (el.nodeType === 1) {
        const e = el as Element;
        if (SKIP_SUBTREE.has(e.tagName) || SKIP_TEXT_ONLY.has(e.tagName)) return true;
        if (e.hasAttribute?.(SKIP_ATTR)) return true;
        if (e.isContentEditable) return true;
      }
      el = el.parentNode;
      depth++;
    }
    return false;
  }

  /** 是否禁止翻译该元素的属性。表单控件的属性要翻，代码块的不用。 */
  function attrsBlocked(el: Element): boolean {
    if (SKIP_SUBTREE.has(el.tagName)) return true;
    if (el.hasAttribute(SKIP_ATTR)) return true;
    let p: Node | null = el.parentNode;
    let depth = 0;
    while (p && depth < 8) {
      if (p.nodeType === 1) {
        const e = p as Element;
        if (SKIP_SUBTREE.has(e.tagName) || e.hasAttribute(SKIP_ATTR)) return true;
      }
      p = p.parentNode;
      depth++;
    }
    return false;
  }

  function translateText(node: Text): void {
    if (getLang() !== "zh") return;
    const raw = node.nodeValue;
    if (!raw) return;

    const leadLen = raw.length - raw.trimStart().length;
    const trailLen = raw.length - raw.trimEnd().length;
    const core = raw.slice(leadLen, raw.length - trailLen);
    if (!core || core.length < 2) return;
    if (produced.has(core)) return; // 已经是译文
    if (textBlocked(node)) return;

    const hit = lookup(core);
    if (!hit || hit === core) return;

    // 每次都记最新的英文原文：React 可能把同一节点更新成新文案。
    textOriginals.set(node, raw);
    produced.add(hit);
    node.nodeValue = raw.slice(0, leadLen) + hit + raw.slice(raw.length - trailLen);
  }

  function translateAttrs(el: Element): void {
    if (getLang() !== "zh") return;
    if (attrsBlocked(el)) return;
    for (const name of ATTRS) {
      const v = el.getAttribute(name);
      if (!v) continue;
      const core = v.trim();
      if (!core || produced.has(core)) continue;
      const hit = lookup(core);
      if (!hit || hit === core) continue;
      let store = attrOriginals.get(el);
      if (!store) {
        store = new Map();
        attrOriginals.set(el, store);
      }
      store.set(name, v);
      produced.add(hit);
      el.setAttribute(name, hit);
    }
  }

  function walk(root: Node): void {
    if (getLang() !== "zh") return;
    if (root.nodeType === 3) {
      translateText(root as Text);
      return;
    }
    if (root.nodeType !== 1) return;
    const el = root as Element;
    if (SKIP_SUBTREE.has(el.tagName) || el.hasAttribute(SKIP_ATTR)) return;

    translateAttrs(el);
    const doc = el.ownerDocument ?? document;
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) {
        if (n.nodeType === 1) {
          const e = n as Element;
          if (SKIP_SUBTREE.has(e.tagName) || SKIP_TEXT_ONLY.has(e.tagName) || e.hasAttribute(SKIP_ATTR)) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n = walker.nextNode();
    while (n) {
      translateText(n as Text);
      n = walker.nextNode();
    }
    // 元素属性单独走一遍（TreeWalker 跳过了元素节点本身）
    const all = el.querySelectorAll("*");
    for (let i = 0; i < all.length; i++) translateAttrs(all[i]);
  }

  let observer: MutationObserver | null = null;

  /**
   * 还原成英文：遍历当前 DOM 找回原文，而不是遍历缓存表——
   * WeakMap 不可遍历，且已卸载的节点本来也不需要还原。
   */
  function restore(): void {
    produced.clear();
    if (typeof document === "undefined" || !document.body) return;

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n = walker.nextNode();
    while (n) {
      const original = textOriginals.get(n as Text);
      if (original !== undefined) {
        try {
          (n as Text).nodeValue = original;
        } catch {
          /* 节点已不可写 */
        }
      }
      n = walker.nextNode();
    }

    const els = document.body.querySelectorAll("*");
    for (let i = 0; i < els.length; i++) {
      const store = attrOriginals.get(els[i]);
      if (!store) continue;
      for (const [name, original] of store) {
        try {
          els[i].setAttribute(name, original);
        } catch {
          /* 忽略 */
        }
      }
    }
  }

  return {
    runNow() {
      if (getLang() !== "zh") return;
      if (document.body) walk(document.body);
    },
    start() {
      if (observer) return;
      if (getLang() !== "zh") return;
      this.runNow();
      observer = new MutationObserver((muts) => {
        if (getLang() !== "zh") return;
        for (const m of muts) {
          if (m.type === "characterData") {
            translateText(m.target as Text);
          } else if (m.type === "childList") {
            m.addedNodes.forEach((n) => walk(n));
          } else if (m.type === "attributes") {
            translateAttrs(m.target as Element);
          }
        }
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [...ATTRS],
      });
    },
    stop() {
      observer?.disconnect();
      observer = null;
      restore();
    },
  };
}
