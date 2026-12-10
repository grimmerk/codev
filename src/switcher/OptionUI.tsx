/**
 * The project-list row renderer passed to react-select.
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */
import { components, OptionProps } from 'react-select';
import { HoverButton } from '../HoverButton';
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
        padding: '6px 10px',
        margin: '1px 0',
        borderRadius: '3px',
        borderLeft: isFocused
          ? `3px solid ${THEME.primary}`
          : '3px solid transparent',
        backgroundColor: isFocused
          ? 'rgba(0, 188, 212, 0.08)'
          : 'transparent',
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
