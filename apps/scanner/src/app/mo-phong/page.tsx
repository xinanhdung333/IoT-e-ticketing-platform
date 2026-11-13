import type { Metadata } from "next";
import { ProteusSim } from "../proteus-sim";

export const metadata: Metadata = { title: "Mô phỏng mạch cổng soát vé" };

export default function SimPage() {
  return <ProteusSim />;
}
