import React from 'react';

/** Loading dots that appear one by one (. .. ...), so a waiting page never looks frozen. Styled in styles.css. */
export const Dots = () => <span className="loading-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>;
