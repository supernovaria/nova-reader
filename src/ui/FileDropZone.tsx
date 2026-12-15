import { useRef, useState } from 'preact/hooks';
import type { NovaDocument } from '../shared/types';

export interface FileDropZoneProps {
  onDocumentReady?: (doc: NovaDocument) => void;
  onFilesSelected?: (files: FileList) => void;
  onError?: (message: string) => void;
  variant?: 'card' | 'overlay';
}

const ACCEPTED_EXTENSIONS = ['.pdf', '.epub', '.md', '.markdown', '.txt', '.html', '.htm'];
const ACCEPT_ATTR = ACCEPTED_EXTENSIONS.join(',');

function isSupportedFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function FileDropZone(props: FileDropZoneProps) {
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const variant = props.variant ?? 'card';

  const handleFiles = (files: FileList | null | undefined) => {
    if (!files || files.length === 0) return;
    const first = files[0];
    if (!isSupportedFile(first)) {
      props.onError?.(
        `Unsupported file "${first.name}". Please choose a PDF, EPUB, Markdown, HTML, or TXT file.`,
      );
      return;
    }
    props.onFilesSelected?.(files);
  };

  const handleDragEnter = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(true);
  };

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const current = e.currentTarget as HTMLElement | null;
    const related = e.relatedTarget as Node | null;
    if (current && related && current.contains(related)) {
      return;
    }
    setDragActive(false);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    handleFiles(e.dataTransfer?.files);
  };

  const handleInputChange = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    handleFiles(input.files);
    input.value = '';
  };

  const openFilePicker = () => {
    inputRef.current?.click();
  };

  return (
    <div
      class={`nova-file-dropzone ${variant === 'overlay' ? 'is-overlay' : 'is-card'}${dragActive ? ' is-drag-over' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        type="file"
        class="nova-file-input"
        accept={ACCEPT_ATTR}
        onChange={handleInputChange}
      />

      <div class="nova-dropzone-inner">
        <div class="nova-dropzone-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
            <polyline points="14 2 14 8 20 8" />
            <path d="M12 18v-6" />
            <path d="m9 15 3-3 3 3" />
          </svg>
        </div>

        <h2 class="nova-dropzone-title">
          {variant === 'overlay' ? 'Drop file to open in Nova Reader' : 'Open a document to read'}
        </h2>
        <p class="nova-dropzone-subtitle">
          Drag and drop a file here, or browse from your computer
        </p>

        {variant === 'card' && (
          <button
            type="button"
            class="nova-dropzone-btn"
            onClick={openFilePicker}
          >
            Choose File
          </button>
        )}

        <div class="nova-dropzone-formats" aria-label="Supported formats">
          <span>PDF</span>
          <span>EPUB</span>
          <span>Markdown</span>
          <span>HTML</span>
          <span>TXT</span>
        </div>
      </div>
    </div>
  );
}
