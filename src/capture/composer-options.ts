export const ratios = ['original', '1:1', '4:3', '4:5', '16:9', '9:16'] as const;
export const backgroundTypes = [
  'transparent',
  'solid',
  'gradient',
  'blurred_capture',
  'image',
] as const;
export const imageFits = ['cover', 'contain', 'fill'] as const;
export const cardStyles = ['plain', 'browser'] as const;
export const alignments = [
  'top-left',
  'top',
  'top-right',
  'left',
  'center',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right',
] as const;

export const defaultCanvas = { ratio: 'original' as (typeof ratios)[number], padding: 0.08 };
export const defaultBackground = {
  type: 'transparent' as (typeof backgroundTypes)[number],
  color: '#18231d',
  gradient: { from: '#043c29', to: '#02ac3e', angle: 135 },
  imageAssetId: null as string | null,
  fit: 'cover' as (typeof imageFits)[number],
  blur: 0,
  opacity: 1,
  brightness: 1,
  scale: 1,
  x: 0.5,
  y: 0.5,
};
export const defaultCard = {
  enabled: true,
  style: 'plain' as (typeof cardStyles)[number],
  color: '#ffffff',
  radius: 0.035,
  shadow: 0.4,
  border: { width: 0, color: '#73867d' },
  padding: 0.02,
  fit: 'contain' as (typeof imageFits)[number],
  align: 'center' as (typeof alignments)[number],
  offsetX: 0,
  offsetY: 0,
  scale: 1,
};

export type Canvas = typeof defaultCanvas;
export type Background = typeof defaultBackground;
export type Card = typeof defaultCard;
export type Composer = { canvas?: Canvas; background?: Background; card?: Card };
