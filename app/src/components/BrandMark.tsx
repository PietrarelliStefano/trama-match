import markUrl from "../brand/trama-mark.svg";

/**
 * The suite's short mark (the amber block with the T, BRAND.md §6 of the trama repo), next to the app's name in the
 * header. `brand/trama-mark.svg` is a copy of `packages/tokens/icons/trama-mark.svg` (trama f8e7e97): it is not yet in
 * what `pnpm sync:match` writes to `vendor/trama/`, so a change in the suite has to be copied by hand.
 */
export function BrandMark({ size = 24 }: { size?: number }) {
  return <img className="brand-mark" src={markUrl} width={size} height={size} alt="" aria-hidden draggable={false} />;
}
