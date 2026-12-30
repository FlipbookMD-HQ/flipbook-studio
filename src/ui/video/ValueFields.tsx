import type { SceneNode } from "@flipbook-md/motion/browser";
import { NumberField, type SliderRange } from "../song/fields";
import type { Property, Value } from "./animations";
import { ColorField } from "./NodeSettings";

const RANGES: Partial<Record<Property, SliderRange>> = {
  scale: { min: 0, max: 4, step: 0.01, square: true },
  opacity: { min: 0, max: 1, step: 0.01 },
  intensity: { min: 0, max: 40, step: 0.1, square: true },
};

/** US-68: one value of an animated setting. Its fields depend on the setting. */
export function ValueFields({
  label,
  property,
  space,
  value,
  onChange,
}: {
  label: string;
  property: Property;
  space: SceneNode["space"];
  value: Value;
  onChange: (value: Value, drag?: string) => string | null;
}) {
  if (typeof value === "string")
    return <ColorField label={label} value={value} onChange={(next, drag) => void onChange(next, drag)} />;
  if (typeof value === "number")
    return (
      <NumberField
        label={label}
        value={value}
        limit={
          property === "opacity"
            ? { min: 0, max: 1, why: "Use a number from 0 to 1." }
            : { min: 0, why: "Use 0 or more." }
        }
        slider={RANGES[property]!}
        onChange={onChange}
      />
    );
  // Something flat only turns around the axis that points at the viewer.
  const shown = property === "rotation" && space === "2d" ? [2] : value.map((_, i) => i);
  const names = property === "position" ? ["across", "up", "near"] : ["around x", "around y", "around z"];
  return shown.map((i) => (
    <NumberField
      key={i}
      label={shown.length === 1 ? label : `${label}, ${names[i]}`}
      unit={property === "rotation" ? "degrees" : undefined}
      value={value[i]!}
      onChange={(next) => onChange(value.map((old, at) => (at === i ? next : old)))}
    />
  ));
}
