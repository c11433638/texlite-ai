import './Editor.scss';

import { pick, throttle } from '@suika/common';
import {
  fontManager,
  exportService,
  initPathKit,
  importService,
  PathTool,
  type SettingValue,
  SuikaEditor,
} from '@suika/core';
import { type FC, useEffect, useRef, useState } from 'react';

import { FONT_FILES } from '@/constant';

import { EditorContext } from '../context';
import { AutoSaveGraphics } from '../store/auto-save-graphs';
import { ClearCanvasDialog } from './ClearCanvasDialog';
import { ContextMenu } from './ContextMenu';
import { Header } from './Header';
import { InfoPanel } from './InfoPanel';
import { LayerPanel } from './LayerPanel';
import { Pages } from './Pages';
import { ProgressOverlay } from './ProgressOverlay';

const topMargin = 48;
const leftRightMargin = 240 * 2;
const clearCanvasHintDelay = 20000;

const USER_PREFERENCE_KEY = 'suika-user-preference';
const storeKeys: Partial<keyof SettingValue>[] = [
  'enablePixelGrid',
  'snapToGrid',
  'enableRuler',

  'keepToolSelectedAfterUse',
  'invertZoomDirection',
  'highlightLayersOnHover',
  'flipObjectsWhileResizing',
  'snapToObjects',
  'smallNudge',
  'bigNudge',
];

const Editor: FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);

  const [suikaEditor, setEditor] = useState<SuikaEditor | null>(null);

  const [progress, setProgress] = useState(0);
  const [clearCanvasOpen, setClearCanvasOpen] = useState(false);

  useEffect(() => {
    if (containerRef.current) {
      const userPreferenceEncoded = localStorage.getItem(USER_PREFERENCE_KEY);
      const userPreference = userPreferenceEncoded
        ? (JSON.parse(userPreferenceEncoded) as Partial<SettingValue>)
        : undefined;

      const editorReference: { value: SuikaEditor | null } = {
        value: null,
      };

      let isCanceled = false;
      let disposeEmbeddedBridge = () => {};

      const changeViewport = throttle(
        () => {
          const editor = editorReference.value;
          if (!editor) return;
          editor.viewportManager.setViewportSize({
            width: document.body.clientWidth - leftRightMargin,
            height: document.body.clientHeight - topMargin,
          });
          editor.render();
        },
        10,
        { leading: false },
      );

      (async () => {
        await fontManager.loadFonts(FONT_FILES);

        const pathTool = new PathTool(await initPathKit());

        setProgress(100);
        if (isCanceled) return;

        const editor = new SuikaEditor({
          containerElement: containerRef.current!,
          width: document.body.clientWidth - leftRightMargin,
          height: document.body.clientHeight - topMargin,
          offsetY: 48,
          offsetX: 240,
          showPerfMonitor: false,
          userPreference: userPreference,
          pathTool,
        });
        editorReference.value = editor;

        const embedded = window.parent !== window;
        const sendToParent = (message: Record<string, unknown>) => {
          if (embedded) window.parent.postMessage(message, window.location.origin);
        };
        const handleParentMessage = (event: MessageEvent) => {
          if (!embedded || event.source !== window.parent || event.origin !== window.location.origin) return;
          const message = event.data as { type?: unknown; content?: unknown; fileName?: unknown; requestId?: unknown };
          if (message.type === 'texlite-ping') {
            sendToParent({ type: 'texlite-suika-ready' });
            return;
          }
          if (message.type === 'texlite-load-svg' && typeof message.content === 'string') {
            try {
              importService.importSVGContent(
                editor,
                message.content,
                typeof message.fileName === 'string' ? message.fileName : undefined,
              );
              sendToParent({ type: 'texlite-suika-loaded', requestId: message.requestId });
            } catch (error) {
              sendToParent({
                type: 'texlite-suika-error',
                requestId: message.requestId,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          }
          if (message.type === 'texlite-request-save') {
            const svg = exportService.getCurrentPageSVG(editor);
            if (!svg) {
              sendToParent({
                type: 'texlite-suika-error',
                requestId: message.requestId,
                message: 'The SVG contains no editable graphics.',
              });
              return;
            }
            sendToParent({ type: 'texlite-suika-saved', requestId: message.requestId, content: svg });
          }
        };
        if (embedded) {
          window.addEventListener('message', handleParentMessage);
          disposeEmbeddedBridge = () => window.removeEventListener('message', handleParentMessage);
          sendToParent({ type: 'texlite-suika-ready' });
        }

        editor.setting.on(
          'update',
          (value: SettingValue, changedKey: keyof SettingValue) => {
            if (!storeKeys.includes(changedKey)) return;

            localStorage.setItem(
              USER_PREFERENCE_KEY,
              JSON.stringify(pick(value, storeKeys)),
            );
          },
        );

        (window as any).editor = editor;

        if (!embedded) new AutoSaveGraphics(editor);

        window.addEventListener('resize', changeViewport);

        setEditor(editor);
      })();

      return () => {
        isCanceled = true;

        editorReference.value?.destroy();
        disposeEmbeddedBridge();
        window.removeEventListener('resize', changeViewport);
        changeViewport.cancel();
      };
    }
  }, [containerRef]);

  return (
    <div>
      <ProgressOverlay
        value={progress}
        clearCanvasHintDelay={clearCanvasHintDelay}
        onClearCanvas={() => setClearCanvasOpen(true)}
      />
      <EditorContext.Provider value={suikaEditor}>
        <Header title="suika" onClearCanvas={() => setClearCanvasOpen(true)} />
        {/* body */}
        <div className="body">
          <div className="suika-editor-left-area">
            <Pages />
            <LayerPanel />
          </div>{' '}
          <div
            ref={containerRef}
            style={{ position: 'absolute', left: 240, top: 0 }}
          />
          <InfoPanel />
          <ContextMenu />
        </div>
      </EditorContext.Provider>
      <ClearCanvasDialog
        open={clearCanvasOpen}
        onOpenChange={setClearCanvasOpen}
      />
    </div>
  );
};

export default Editor;
