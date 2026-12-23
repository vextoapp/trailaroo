import { rt } from "@trailaroo/core/record-i18n";

/** The nearest of the eight compass points, in words: "north-east". */
export const compassText = (bearing: number): string => rt(`record.compass.${(Math.round(bearing / 45) % 8) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7}`);

const SIDES = ["ahead", "right", "behind", "left"] as const;
/** Which side of the way the phone points a bearing is on: "to your left". */
export const whereText = (bearing: number, heading: number): string => rt(`record.where.${SIDES[Math.round(((bearing - heading + 360) % 360) / 90) % 4] as (typeof SIDES)[number]}`);

/** A bearing as a whole number of degrees, 0 to 359. */
export const degreesText = (bearing: number): string => String(Math.round(bearing) % 360);
