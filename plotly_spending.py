#!/usr/bin/env python3
"""Interactive (Plotly) monthly spending-by-card chart."""

from __future__ import annotations

import plotly.graph_objects as go

from plot_spending import (
    AVG_COLOR,
    MA_COLOR,
    card_color,
    month_label,
    monthly_totals,
    moving_average,
)


def plot_monthly_plotly(
    months: list[str],
    card_names: list[str],
    data: dict[str, dict[str, float]],
    *,
    window: int = 3,
    title: str | None = None,
) -> go.Figure:
    """Grouped bars per card + avg hline + moving-average line, with hover."""
    totals = monthly_totals(months, card_names, data)
    avg = sum(totals) / len(totals) if totals else 0.0
    ma = moving_average(totals, window)
    x_labels = [month_label(m) for m in months]
    month_totals = {m: totals[i] for i, m in enumerate(months)}

    if title is None and months:
        title = (
            f"Monthly spending by card "
            f"({month_label(months[0])} – {month_label(months[-1])})"
        )
    elif title is None:
        title = "Monthly spending by card"

    fig = go.Figure()

    for i, card in enumerate(card_names):
        values = [data[m].get(card, 0.0) for m in months]
        pcts = []
        for m, v in zip(months, values):
            mt = month_totals[m]
            # % of |month net| so paybacks still get a useful hover share
            denom = abs(mt) if mt else 0.0
            pcts.append(100.0 * v / denom if denom else 0.0)
        color = card_color(card, i)
        fig.add_trace(
            go.Bar(
                name=card,
                x=x_labels,
                y=values,
                customdata=list(zip(months, pcts)),
                marker_color=color,
                hovertemplate=(
                    "<b>%{x}</b><br>"
                    f"{card}: $%{{y:,.2f}}<br>"
                    "%{customdata[1]:.1f}% of month net"
                    "<extra></extra>"
                ),
            )
        )

    # Moving average of total
    ma_x = [x_labels[i] for i, v in enumerate(ma) if v is not None]
    ma_y = [v for v in ma if v is not None]
    if ma_x:
        fig.add_trace(
            go.Scatter(
                name=f"{window}-mo moving avg (total)",
                x=ma_x,
                y=ma_y,
                mode="lines+markers",
                line=dict(color=MA_COLOR, width=2.5),
                marker=dict(size=7, color=MA_COLOR),
                hovertemplate=(
                    "<b>%{x}</b><br>"
                    f"{window}-mo MA: $%{{y:,.2f}}"
                    "<extra></extra>"
                ),
            )
        )

    fig.add_hline(
        y=avg,
        line_dash="dot",
        line_color=AVG_COLOR,
        line_width=2,
        annotation_text=f"Avg month net ${avg:,.0f}",
        annotation_position="top left",
    )
    # Zero line helps when paybacks pull bars below zero
    if any(v < 0 for t in totals for v in [t]) or any(
        data[m].get(c, 0.0) < 0 for m in months for c in card_names
    ):
        fig.add_hline(y=0, line_color="#cbd5e1", line_width=1)

    total_spend = sum(totals)
    fig.update_layout(
        title=dict(text=title, x=0.01, xanchor="left"),
        barmode="relative",  # stack negatives below zero within the group layout
        template="plotly_dark",
        paper_bgcolor="rgba(0,0,0,0)",
        plot_bgcolor="rgba(0,0,0,0)",
        font=dict(color="#e7ecf3"),
        hovermode="closest",
        legend=dict(orientation="h", yanchor="bottom", y=1.02, x=0),
        yaxis=dict(
            title="Spending ($)",
            tickprefix="$",
            separatethousands=True,
            automargin=True,
        ),
        xaxis=dict(title="Month", tickangle=-45, automargin=True),
        margin=dict(l=52, r=12, t=80, b=80),
        height=520,
        bargap=0.15,
        annotations=[
            dict(
                text=(
                    f"Net total: ${total_spend:,.0f} · Avg month net: ${avg:,.0f} · "
                    f"Months: {len(months)}"
                ),
                xref="paper",
                yref="paper",
                x=1,
                y=-0.18,
                showarrow=False,
                font=dict(size=11, color="#64748b"),
                xanchor="right",
            )
        ],
    )
    # Grouped bars (not stacked) so each card stays visible side-by-side
    fig.update_layout(barmode="group")
    return fig
