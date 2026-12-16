import type { IReaderEngine } from '../../shared/types';
import type { StageHandleRef } from '../stage-handle';

export interface SearchPanelProps {
  engine: IReaderEngine;
  /** The text stage, for painting matches (null while RSVP is showing) */
  stageRef: StageHandleRef;
}

/** Search bar and result list (reads ./search-state). Foundations stub: renders nothing yet. */
export function SearchPanel(_props: SearchPanelProps) {
  return null;
}
