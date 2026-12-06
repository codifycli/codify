import { Text } from 'ink';
import React, { useEffect, useState } from 'react';

import { ACCENT } from '../../theme.js';

// The `dots` spinner from cli-spinners (MIT, Sindre Sorhus)
export const DOTS_SPINNER = {
  interval: 80,
  frames: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
};

const SPINNERS = { dots: DOTS_SPINNER };

type Props = {
    /**
     * Type of a spinner.
     *
     * @default dots
     */
    type?: keyof typeof SPINNERS;

    label?: string;

    /** Bold label (the step that is running) */
    bold?: boolean;

    /** Spinner and label dim: background steps (planning, initializing plugins) */
    dim?: boolean;
};

/**
 * Spinner.
 */
function Spinner({ type = 'dots', label, bold, dim }: Props) {
    const [frame, setFrame] = useState(0);
    const spinner = SPINNERS[type];

    useEffect(() => {
        const timer = setInterval(() => {
            setFrame(previousFrame => {
                const isLastFrame = previousFrame === spinner.frames.length - 1;
                return isLastFrame ? 0 : previousFrame + 1;
            });
        }, spinner.interval);

        return () => {
            clearInterval(timer);
        };
    }, [spinner]);

    if (dim) {
        return <Text dimColor>{spinner.frames[frame]} {label}</Text>;
    }

    return <Text><Text color={ACCENT}>{spinner.frames[frame]}</Text> <Text bold={bold}>{label}</Text></Text>;
}

export default Spinner;