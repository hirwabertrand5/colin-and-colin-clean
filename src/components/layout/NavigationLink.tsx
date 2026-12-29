import { forwardRef } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { prepareNavigation } from '../../navigation/prepareNavigation';

/** Warm page code on hover/focus. Fetch private data only on navigation intent. */
const NavigationLink = forwardRef<HTMLAnchorElement, LinkProps>((props, ref) => {
  const href = typeof props.to === 'string' ? props.to : `${props.to.pathname || ''}${props.to.search || ''}`;
  return <Link {...props} ref={ref} data-navigation-path={href}
    onMouseEnter={event => { props.onMouseEnter?.(event); prepareNavigation(href, false); }}
    onFocus={event => { props.onFocus?.(event); prepareNavigation(href, false); }}
    onPointerDown={event => { props.onPointerDown?.(event); if (!event.defaultPrevented && event.button === 0) prepareNavigation(href); }}
    onClick={event => { props.onClick?.(event); if (!event.defaultPrevented) prepareNavigation(href); }}
  />;
});
NavigationLink.displayName = 'NavigationLink';
export default NavigationLink;
