import type { StageProps } from '../shared/types';
import { ProseStage } from './ProseStage';
import { RsvpStage } from './RsvpStage';

export function SplitStage(props: StageProps) {
  return (
    <div class="nova-split-stage">
      <div class="nova-split-upper">
        <RsvpStage {...props} compact />
      </div>
      <div class="nova-split-divider" role="separator" aria-orientation="horizontal" />
      <div class="nova-split-lower">
        <ProseStage {...props} compactStrip />
      </div>
    </div>
  );
}
