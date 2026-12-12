/*
From Uiverse.io by monkey_8812 - https://uiverse.io/monkey_8812/curly-moth-56
MIT License, Copyright (c) monkey_8812 (Monkey Z)
*/
import React from "react";

export interface UiverseGlassCardProps {
  title?: string;
  subtitle?: string;
  footerText?: string;
  tagTop?: string;
  tagBottom?: string;
  onActionClick?: () => void;
}

export const UiverseGlassCard: React.FC<UiverseGlassCardProps> = ({
  title = "Card",
  subtitle = "text",
  footerText = "2025",
  tagTop = "UIverse",
  tagBottom = "card",
  onActionClick,
}) => {
  return (
    <div className="uiverse-card">
      <div className="uiverse-card-bg">
        <div className="uiverse-card-inner-shape" />
      </div>

      <div className="uiverse-card-orb-wrap">
        <div className="uiverse-card-orb" />
      </div>

      <div className="uiverse-card-overlay">
        <div className="uiverse-card-glass">
          <span className="uiverse-card-title">{title}</span>
          <span className="uiverse-card-subtitle">{subtitle}</span>
          <div className="uiverse-card-footer">
            <span className="uiverse-card-year">{footerText}</span>
          </div>
        </div>

        <div className="uiverse-card-side">
          <span className="uiverse-card-tag-top">{tagTop}</span>
          <span className="uiverse-card-tag-bottom">{tagBottom}</span>
          <button
            type="button"
            className="uiverse-card-action"
            onClick={onActionClick}
            aria-label={`Open ${title}`}
          >
            <span className="uiverse-card-arrow">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" width="16" height="16">
                <g fill="none">
                  <path
                    d="M4.646 2.146a.5.5 0 0 0 0 .708L7.793 6L4.646 9.146a.5.5 0 1 0 .708.708l3.5-3.5a.5.5 0 0 0 0-.708l-3.5-3.5a.5.5 0 0 0-.708 0z"
                    fill="currentColor"
                  />
                </g>
              </svg>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
