import * as React from "react";
import { createTranslator, type Lang, type Translator } from "./domTranslator";
import { ZH } from "./dictionary";

const STORAGE_KEY = "openseo.lang";

function readInitialLang(): Lang {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "zh" || v === "en") return v;
  } catch {
    /* 隐私模式下 localStorage 可能不可用 */
  }
  // 英文原版优先：未选择过语言时保持英文，中文是主动开启的辅助语言。
  return "en";
}

type I18nContextValue = {
  lang: Lang;
  setLang: (lang: Lang) => void;
  /** 在 JS 里需要中文文案时使用（toast、校验消息等）。 */
  t: (text: string) => string;
};

const I18nContext = React.createContext<I18nContextValue>({
  lang: "en",
  setLang: () => {},
  t: (text) => text,
});

export function useI18n(): I18nContextValue {
  return React.useContext(I18nContext);
}

/**
 * 界面双语层。默认英文原版，中文是需要主动开启的辅助语言，选择记在 localStorage。
 * 切换时先还原英文原文，再按需重新翻译，保证 DOM 与 React 的虚拟 DOM 不打架。
 */
export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = React.useState<Lang>(readInitialLang);
  const langRef = React.useRef(lang);
  langRef.current = lang;

  const translatorRef = React.useRef<Translator | null>(null);
  if (!translatorRef.current) {
    translatorRef.current = createTranslator(ZH, () => langRef.current);
  }

  // 用 layout effect 保证首屏在绘制前就完成翻译，避免英文闪一下。
  React.useLayoutEffect(() => {
    const translator = translatorRef.current!;
    translator.stop();
    if (lang === "zh") translator.start();
  }, [lang]);

  React.useEffect(() => {
    return () => translatorRef.current?.stop();
  }, []);

  const setLang = React.useCallback((next: Lang) => {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* 忽略写入失败 */
    }
    setLangState(next);
  }, []);

  const value = React.useMemo<I18nContextValue>(
    () => ({
      lang,
      setLang,
      t: (text: string) => (lang === "zh" ? (ZH[text] ?? text) : text),
    }),
    [lang, setLang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
