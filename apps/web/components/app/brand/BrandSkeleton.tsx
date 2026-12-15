/** The brand page before its data: the hero, the chart, two lines of text and the order panel as gray shapes. */
export function BrandSkeleton() {
  return (
    <div className="bp" role="status" aria-label="Loading the company">
      <div className="bp-hero">
        <div className="bp-hero-in">
          <div className="bp-sk-band bp-sk-name" />
          <div className="bp-sk-band bp-sk-price" />
        </div>
      </div>
      <div className="skel bp-chart bp-sk-chart" />
      <div className="bp-main">
        <div className="skel bp-sk-text" />
        <div className="skel bp-sk-text short" />
      </div>
      <div className="skel bp-sk-order" />
    </div>
  );
}
