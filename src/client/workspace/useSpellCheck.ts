import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../api";
import type { SpellCheckJump } from "../LatexEditor";
import type { SpellCheckIssue } from "../spellCheck";

interface UseSpellCheckOptions {
  active: boolean;
  projectId: string;
  activeFile: string;
  content: string;
  dictionaryWords: string[];
}

function spellCheckIssueKey(issue: Pick<SpellCheckIssue, "word" | "kind" | "message">): string {
  return `${issue.kind}:${issue.word.trim().toLocaleLowerCase("en-US")}:${issue.message.trim().toLocaleLowerCase("en-US")}`;
}

export function useSpellCheck({ active, projectId, activeFile, content, dictionaryWords }: UseSpellCheckOptions) {
  const [issues, setIssues] = useState<SpellCheckIssue[]>([]);
  const [ignoredIssueKeys, setIgnoredIssueKeys] = useState<string[]>([]);
  const [checkedSource, setCheckedSource] = useState("");
  const [checkedFile, setCheckedFile] = useState("");
  const [index, setIndex] = useState(0);
  const [jump, setJump] = useState<SpellCheckJump | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [fallbackOnly, setFallbackOnly] = useState(false);
  const [failureDismissed, setFailureDismissed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const request = useRef(0);
  const autoRetryRef = useRef(false);
  const failureDismissedRef = useRef(false);
  const contentRef = useRef(content);
  const activeFileRef = useRef(activeFile);
  const jumpNonce = useRef(0);
  contentRef.current = content;
  activeFileRef.current = activeFile;
  failureDismissedRef.current = failureDismissed;

  useEffect(() => {
    const storageKey = `texlite:ignored-writing-issues:${projectId}`;
    try {
      const stored = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]") as unknown;
      // Spelling ignores are represented by the project dictionary. Remove
      // legacy local spelling entries so deleting a dictionary word restores
      // the Harper diagnostic instead of leaving it hidden in this browser.
      const grammarKeys = Array.isArray(stored)
        ? stored.filter((value): value is string => typeof value === "string" && !value.startsWith("spelling:"))
        : [];
      setIgnoredIssueKeys(grammarKeys);
      if (Array.isArray(stored) && grammarKeys.length !== stored.length) {
        window.localStorage.setItem(storageKey, JSON.stringify(grammarKeys));
      }
    } catch {
      setIgnoredIssueKeys([]);
    }
  }, [projectId]);

  useEffect(() => {
    setIssues([]);
    setCheckedSource("");
    setCheckedFile("");
    setJump(null);
    // A failure is scoped to one file/dictionary request. Do not carry a
    // transient Harper/network failure into the next file or dictionary
    // revision, where it would otherwise suppress checking indefinitely.
    setFailure(null);
    setFallbackOnly(false);
    setFailureDismissed(false);
  }, [activeFile, dictionaryWords]);

  useEffect(() => {
    setFailure(null);
    setFallbackOnly(false);
    setFailureDismissed(false);
  }, [projectId]);

  useEffect(() => {
    setIndex((current) => issues.length ? Math.min(current, issues.length - 1) : 0);
  }, [issues]);

  useEffect(() => {
    const currentRequest = ++request.current;
    if (!active || !activeFile) {
      setIssues([]);
      setCheckedSource("");
      setCheckedFile("");
      setJump(null);
      return;
    }
    if (failure) {
      setIssues([]);
      setCheckedSource("");
      setCheckedFile("");
      return;
    }
    const source = content;
    const file = activeFile;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setFailure(null);
      setFallbackOnly(false);
      void (async () => {
        try {
          const { lintLatex, isHarperLintSupersededError } = await import("../spellCheck");
          if (cancelled || currentRequest !== request.current || contentRef.current !== source || activeFileRef.current !== file) return;
          let nextIssues: SpellCheckIssue[];
          try {
            nextIssues = (await lintLatex(projectId, file, source, dictionaryWords))
              .filter((issue) => !ignoredIssueKeys.includes(spellCheckIssueKey(issue)));
          } catch (error) {
            if (isHarperLintSupersededError(error)) return;
            throw error;
          }
          if (cancelled || currentRequest !== request.current || contentRef.current !== source || activeFileRef.current !== file) return;
          autoRetryRef.current = false;
          setFallbackOnly(false);
          setFailureDismissed(false);
          setIssues(nextIssues);
          setCheckedSource(source);
          setCheckedFile(file);
          setIndex(0);
          setJump(null);
        } catch (error) {
          if (cancelled || currentRequest !== request.current || contentRef.current !== source || activeFileRef.current !== file) return;
          setIssues([]);
          setCheckedSource("");
          setCheckedFile("");
          const expectedFallback = error instanceof ApiError && error.code === "HARPER_UNAVAILABLE";
          setFailure(error instanceof Error ? error.message : String(error));
          setFallbackOnly(expectedFallback);
          const wasAutoRetry = autoRetryRef.current;
          autoRetryRef.current = false;
          // Keep a deliberately dismissed banner closed across background
          // retries. A manual retry or a new file/dictionary revision resets
          // the dismissal state explicitly.
          setFailureDismissed(wasAutoRetry ? failureDismissedRef.current : false);
        }
      })();
    }, 700);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, projectId, activeFile, content, dictionaryWords, ignoredIssueKeys, retryToken, failure]);

  useEffect(() => {
    if (!failure || !active) return;
    // Host Harper is a best-effort service. Keep the browser spellchecker fallback
    // active immediately, but retry in the background so one temporary
    // network/worker failure does not become a permanent state. Going back
    // online retries at once; the timer is deliberately long enough not to
    // create a request loop while a server is unavailable.
    let retried = false;
    const retry = () => {
      if (retried) return;
      retried = true;
      autoRetryRef.current = true;
      setFailure(null);
      setRetryToken((current) => current + 1);
    };
    const timer = window.setTimeout(retry, 15_000);
    window.addEventListener("online", retry, { once: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", retry);
    };
  }, [failure, active]);

  const visible = active && checkedFile === activeFile && checkedSource === content;
  const summary = useMemo(() => visible ? {
    total: issues.length,
    unique: new Set(issues.map((issue) => `${issue.kind}:${issue.word.toLocaleLowerCase("en-US")}`)).size
  } : null, [visible, issues]);

  const jumpToIssue = (requestedIndex: number) => {
    if (!issues.length) return;
    const nextIndex = Math.max(0, Math.min(requestedIndex, issues.length - 1));
    const issue = issues[nextIndex];
    setIndex(nextIndex);
    setJump({ from: issue.from, to: issue.to, nonce: ++jumpNonce.current });
  };

  return {
    issues: visible ? issues : [],
    jump: visible ? jump : null,
    index,
    summary,
    jumpToIssue,
    // Harper is optional. Its absence is a normal operating mode because the
    // editor continues with the browser's native spellchecker. Keep retrying
    // in the background, but do not present that expected fallback as an
    // error banner. Transport and unexpected server failures remain visible.
    error: active && !failureDismissed && !fallbackOnly ? failure : null,
    nativeFallback: active && Boolean(failure),
    retry: () => {
      autoRetryRef.current = false;
      setFailure(null);
      setFailureDismissed(false);
      setRetryToken((current) => current + 1);
    },
    ignoreIssue: (issue: SpellCheckIssue) => {
      if (issue.kind === "spelling") return;
      const key = spellCheckIssueKey(issue);
      setIgnoredIssueKeys((current) => {
        if (current.includes(key)) return current;
        const next = [...current, key];
        try {
          window.localStorage.setItem(`texlite:ignored-writing-issues:${projectId}`, JSON.stringify(next));
        } catch {
          // Ignore storage failures; the current editor can still hide the issue.
        }
        return next;
      });
      setIssues((current) => current.filter((candidate) => spellCheckIssueKey(candidate) !== key));
    },
    dismissError: () => {
      autoRetryRef.current = false;
      setFailureDismissed(true);
    }
  };
}
