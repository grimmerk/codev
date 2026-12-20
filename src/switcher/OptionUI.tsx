/**
 * The project-list row renderer passed to react-select.
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */
import { components, OptionProps } from 'react-select';
import { HoverButton } from '../HoverButton';
import { RADIUS, SURFACE } from '../ui-tokens';
import { THEME } from './styles';
import type { SelectInputOptionInterface } from './types';

// Enhanced Option component with improved styling and hover effects
export const OptionUI = (
  props: OptionProps<SelectInputOptionInterface>,
  onDeleteClick?: (data: any) => void,
  onCmdClick?: (path: string) => void,
) => {
  const { selectOption, selectProps, data, isSelected, isFocused } = props;
  const { value, label } = data;

  return (
    <div
      key={value}
      onClickCapture={(e) => {
        if (e.metaKey && onCmdClick) {
          e.stopPropagation();
          e.preventDefault();
          onCmdClick(value);
        }
      }}
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        // No vertical padding: the 34px height already centres the row,
        // and the 6px top and bottom made each row 46px (content-box) —
        // ten projects to an 800x600 window instead of thirteen.
        padding: '0 10px',
        margin: '1px 0',
        borderRadius: RADIUS.chip,
        borderLeft: isFocused
          ? `3px solid ${THEME.primary}`
          : '3px solid transparent',
        // The same selected row as Sessions: graphite fill, turquoise edge.
        backgroundColor: isFocused ? SURFACE.rowSelected : 'transparent',
        transition: 'background-color 0.15s',
        cursor: 'pointer',
        height: '34px', // Match item height
      }}
    >
      <components.Option {...props} />
      <div>
        <HoverButton
          width={22}
          height={22}
          onClick={(e) => {
            e.stopPropagation(); // Prevent triggering selection
            if (onDeleteClick) {
              onDeleteClick(data);
            }
          }}
        >
          ✕
        </HoverButton>
      </div>
    </div>
  );
};
