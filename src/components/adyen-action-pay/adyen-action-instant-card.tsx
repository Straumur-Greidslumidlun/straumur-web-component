import { h, ComponentChildren } from "preact";
import "./adyen-action-instant-card.css";

interface AdyenActionInstantCardProps {
  logo: h.JSX.Element;
  title: string;
  /** The AdyenActionPay body: our pay button, replaced by the QR code once Adyen shows it. */
  children: ComponentChildren;
}

/**
 * Alipay / WeChat Pay as a one-click option: their own card (brand mark, title, pay button), no radio row —
 * the same treatment Kortalán gets (KortalanInstantCard). Used when the method is in `instantPayments` or is
 * the widget's only payment method. Renders in the method's own slot of `orderPaymentMethods`, never in the
 * Google Pay / Apple Pay express row.
 */
function AdyenActionInstantCard({ logo, title, children }: AdyenActionInstantCardProps): h.JSX.Element {
  return (
    <div className="straumur__adyen-action-instant-card">
      <p className="straumur__adyen-action-instant-card__title">
        {logo}
        <span>{title}</span>
      </p>
      {children}
    </div>
  );
}

export default AdyenActionInstantCard;
