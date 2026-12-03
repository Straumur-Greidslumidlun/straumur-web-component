import { h } from "preact";
import "./adyen-action-pay.css";

/**
 * Brand mark for an Adyen payment method, served by Adyen's logo CDN — the same images Adyen's own
 * components show, so we don't redraw third-party brand artwork. Decorative: the row title names the method.
 */
function AdyenLogo({ name, environment }: { name: string; environment: "test" | "live" }): h.JSX.Element {
  return (
    <img
      className="straumur__adyen-action-pay__logo"
      src={`https://checkoutshopper-${environment}.adyen.com/checkoutshopper/images/logos/${name}.svg`}
      alt=""
      aria-hidden="true"
    />
  );
}

export default AdyenLogo;
