import { Suspense } from "react";
import { PurchaseWizard } from "./purchase-wizard";

export default function ApiPurchasePage() {
  return <Suspense fallback={null}><PurchaseWizard /></Suspense>;
}
