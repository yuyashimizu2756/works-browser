/**
 * #120: クリップ走査（#116）が入るまでのサンプル。
 *
 * 画面を確認できるように、プロトタイプの `examples/library.sample.json` と同じ
 * 内容のクリップを 2 本だけ持つ。走査結果を `PromptClip[]` で渡せるようになったら
 * このファイルは消して `PromptLabView` の `clips` を差し替える。
 */
import type { PromptClip } from './model'

export const SAMPLE_CLIPS: PromptClip[] = [
  {
    id: 'sample_room/01_window',
    batch: 'sample_room',
    name: '01_window',
    chunks: [
      {
        id: 'room-1',
        text: 'A quiet room in late afternoon.',
        role: 'style',
        weight: 1,
      },
      {
        id: 'room-2',
        text: '<Picture 1> sets the layout: one window, a low table, a chair with a folded blanket.',
        role: 'identity',
        weight: 1,
      },
      {
        id: 'room-3',
        text: 'She stands by the window with a paper cup in both hands, looking out at the street.',
        role: 'action',
        weight: 1,
      },
      {
        id: 'room-4',
        text: 'Medium shot, hand-held.',
        role: 'camera',
        weight: 1,
      },
      {
        id: 'room-5',
        text: 'Soft daylight from the left (dust in the air).',
        role: 'light',
        weight: 1,
      },
      {
        id: 'room-6',
        text: 'She turns her head toward the camera and says in Japanese: <d>[Japanese] もう夕方だね。</d>',
        role: 'dialogue',
        weight: 1,
      },
      {
        id: 'room-7',
        text: 'Room tone, distant traffic, the cup settling on the table.',
        role: 'audio',
        weight: 1,
      },
      {
        id: 'room-8',
        text: 'No music.',
        role: 'audio',
        weight: 1,
      },
    ],
  },
  {
    id: 'sample_street/01_crossing',
    batch: 'sample_street',
    name: '01_crossing',
    chunks: [
      {
        id: 'street-1',
        text: 'A narrow street after rain.',
        role: 'style',
        weight: 1,
      },
      {
        id: 'street-2',
        text: 'She waits at the crossing in a light coat, hands in her pockets, watching the signal.',
        role: 'action',
        weight: 1,
      },
      {
        id: 'street-3',
        text: 'Wide shot from across the road, slight zoom.',
        role: 'camera',
        weight: 1,
      },
      {
        id: 'street-4',
        text: 'Overcast sky, wet asphalt reflecting the sign.',
        role: 'light',
        weight: 1,
      },
      {
        id: 'street-5',
        text: 'She steps forward and says in Japanese: <d>[Japanese] 行こう。</d>',
        role: 'dialogue',
        weight: 1,
      },
      {
        id: 'street-6',
        text: 'Footsteps in shallow water, a passing bicycle, the signal ticking.',
        role: 'audio',
        weight: 1,
      },
      {
        id: 'street-7',
        text: 'No music.',
        role: 'audio',
        weight: 1,
      },
    ],
  },
]
