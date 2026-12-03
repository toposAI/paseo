import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { gallerySlideIndex, layoutAssistantImageSlot } from "@/utils/assistant-image-gallery";
import {
  ASSISTANT_IMAGE_DEFAULT_ASPECT_RATIO,
  getAssistantImageMetadata,
  type AssistantImageEntry,
} from "@/utils/assistant-image-metadata";

/** Share of the window height one image may take, so a tall image is seen whole. */
export const ASSISTANT_IMAGE_MAX_HEIGHT_RATIO = 0.6;

export interface GalleryCell {
  image: AssistantImageEntry;
  occurrenceKey: string;
  size: { width: number; height: number };
  onAspectRatio: (ratio: number) => void;
}

/** Several images take the room of one: swipe sideways (or use the arrows) to switch. */
export function AssistantImageGallery({
  images,
  occurrenceKey,
  serverId,
  workspaceRoot,
  renderImage,
}: {
  images: AssistantImageEntry[];
  occurrenceKey: string;
  serverId?: string;
  workspaceRoot?: string;
  renderImage: (cell: GalleryCell) => ReactNode;
}) {
  const { height: windowHeight } = useWindowDimensions();
  const scrollRef = useRef<ScrollView>(null);
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  const [measuredRatios, setMeasuredRatios] = useState<Record<number, number>>({});
  const count = images.length;
  const current = Math.min(index, count - 1);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const next = Math.floor(event.nativeEvent.layout.width);
      setWidth(next);
      // Rotating or resizing changes the slide width; stay on the same image.
      scrollRef.current?.scrollTo({ x: current * next, animated: false });
    },
    [current],
  );
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      setIndex(gallerySlideIndex(event.nativeEvent.contentOffset.x, width, count));
    },
    [count, width],
  );
  const handleMeasuredRatio = useCallback((at: number, ratio: number) => {
    setMeasuredRatios((known) => (known[at] === ratio ? known : { ...known, [at]: ratio }));
  }, []);
  const show = useCallback(
    (next: number) => {
      setIndex(next);
      scrollRef.current?.scrollTo({ x: next * width, animated: true });
    },
    [width],
  );
  const showPrevious = useCallback(() => show(current - 1), [current, show]);
  const showNext = useCallback(() => show(current + 1), [current, show]);

  const aspectRatios = images.map(
    (image, at) =>
      measuredRatios[at] ??
      getAssistantImageMetadata({ source: image.source, serverId, workspaceRoot })?.aspectRatio ??
      ASSISTANT_IMAGE_DEFAULT_ASPECT_RATIO,
  );
  const layout = layoutAssistantImageSlot({
    aspectRatios,
    availableWidth: width,
    maxHeight: windowHeight * ASSISTANT_IMAGE_MAX_HEIGHT_RATIO,
  });
  const slideStyle = useMemo(
    () => [styles.slide, { width, height: layout.height }],
    [layout.height, width],
  );
  const caption = images[current]?.caption;

  return (
    <View onLayout={handleLayout} style={styles.container}>
      {count > 1 || caption ? (
        <View style={styles.header}>
          <Text style={styles.caption} numberOfLines={1}>
            {caption ?? ""}
          </Text>
          {count > 1 ? (
            <>
              <Arrow
                label="‹"
                name="Previous image"
                disabled={current === 0}
                onPress={showPrevious}
              />
              <Text style={styles.count}>{`${current + 1} / ${count}`}</Text>
              <Arrow
                label="›"
                name="Next image"
                disabled={current === count - 1}
                onPress={showNext}
              />
            </>
          ) : null}
        </View>
      ) : null}
      <ScrollView
        ref={scrollRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        testID="assistant-image-carousel"
      >
        {layout.sizes.map((size, at) => (
          // The same source may appear twice, so the position is the identity.
          // eslint-disable-next-line react/no-array-index-key
          <View key={`${occurrenceKey}:image:${at}`} style={slideStyle}>
            <Slide
              at={at}
              image={images[at]!}
              occurrenceKey={`${occurrenceKey}:image:${at}`}
              width={size.width}
              height={size.height}
              onMeasured={handleMeasuredRatio}
              renderImage={renderImage}
            />
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

function Slide({
  at,
  image,
  occurrenceKey,
  width,
  height,
  onMeasured,
  renderImage,
}: {
  at: number;
  image: AssistantImageEntry;
  occurrenceKey: string;
  width: number;
  height: number;
  onMeasured: (at: number, ratio: number) => void;
  renderImage: (cell: GalleryCell) => ReactNode;
}) {
  const onAspectRatio = useCallback((ratio: number) => onMeasured(at, ratio), [at, onMeasured]);
  const size = useMemo(() => ({ width, height }), [width, height]);
  return <>{renderImage({ image, occurrenceKey, size, onAspectRatio })}</>;
}

function Arrow({
  label,
  name,
  disabled,
  onPress,
}: {
  label: string;
  name: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={disabled ? styles.arrowOff : styles.arrow}
      accessibilityRole="button"
      accessibilityLabel={name}
      hitSlop={8}
    >
      <Text style={styles.arrowText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[1],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  caption: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  count: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  arrow: {
    width: 32,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  arrowOff: {
    width: 32,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    opacity: 0.3,
  },
  arrowText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
  },
  slide: {
    alignItems: "center",
    justifyContent: "center",
  },
}));
