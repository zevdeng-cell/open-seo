import { cn } from "cn";
import { useI18n } from "./I18nProvider";

/**
 * 中英文切换。data-no-i18n 防止翻译层把自己也翻了。
 */
export function LanguageToggle({ className }: { className?: string }) {
  const { lang, setLang } = useI18n();

  return (
    <div
      data-no-i18n
      role="group"
      aria-label="Language / 语言"
      className={cn(
        "inline-flex items-center gap-0.5 rounded-md border border-border/60 bg-card/70 p-0.5 text-[11px] font-medium backdrop-blur",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setLang("zh")}
        aria-pressed={lang === "zh"}
        className={cn(
          "rounded px-2 py-1 leading-none transition-colors",
          lang === "zh"
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        中文
      </button>
      <button
        type="button"
        onClick={() => setLang("en")}
        aria-pressed={lang === "en"}
        className={cn(
          "rounded px-2 py-1 leading-none transition-colors",
          lang === "en"
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        EN
      </button>
    </div>
  );
}
