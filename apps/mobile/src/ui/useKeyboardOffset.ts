import { type ComponentRef, useCallback, useEffect, useState } from 'react';
import type { View } from 'react-native';

/**
 * How far down the window a screen starts (the header above it), for KeyboardAvoidingView's
 * keyboardVerticalOffset. Without it, a box pinned to the bottom of a screen under a header ends up
 * behind the keyboard by the header's height. Measured, so it is right for every header and phone.
 * Give `attach` (as the ref) and `onLayout` to the screen's outer view.
 */
export function useKeyboardOffset() {
  const [node, setNode] = useState<ComponentRef<typeof View> | null>(null);
  const [offset, setOffset] = useState(0);
  const onLayout = useCallback(() => {
    node?.measureInWindow((_x, y) => {
      if (Number.isFinite(y)) setOffset(Math.max(0, Math.round(y)));
    });
  }, [node]);
  // The first layout can arrive before the view is attached here: measure again once it is.
  useEffect(() => {
    if (!node) return;
    const frame = requestAnimationFrame(onLayout);
    return () => cancelAnimationFrame(frame);
  }, [node, onLayout]);
  return { attach: setNode, onLayout, offset };
}
