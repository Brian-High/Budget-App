#!/usr/bin/env python3
"""Interactive (Plotly) spending-by-category charts."""

from __future__ import annotations

import plotly.graph_objects as go
from plotly.subplots import make_subplots

from chart_layout import (
    amount_axis_ticks,
    category_label_annotations,
    horizontal_bar_range,
)
from plot_categories import (
    GROUP_COLORS,
    color_for,
    fold_remainder_into_other,
    month_label,
    order_stack_categories,
    pick_plot_categories,
)


def plot_categories_plotly(
    categories: list[str],
    totals: dict[str, float],
    months: list[str],
    monthly: dict[str, dict[str, float]],
    *,
    top_n: int = 8,
    title: str | None = None,
) -> go.Figure:
    """Dual panel: ranked totals (horizontal) + monthly stacked bars."""
    stack_order = order_stack_categories(categories, totals)
    top, remainder = pick_plot_categories(stack_order, totals, top_n)
    plot_cats, bar_totals, monthly_plot, used_other = fold_remainder_into_other(
        top, remainder, totals, monthly, months
    )

    colors = {c: color_for(c, i) for i, c in enumerate(plot_cats)}
    if "Other" in colors and "Other" not in GROUP_COLORS:
        colors["Other"] = "#c7c7c7"

    bar_cats = sorted(bar_totals.keys(), key=lambda c: bar_totals[c])
    amounts = [bar_totals[c] for c in bar_cats]
    x_labels = [month_label(m) for m in months]
    month_totals = {
        m: sum(monthly_plot[m].get(c, 0.0) for c in plot_cats) for m in months
    }

    if title is None and months:
        title = (
            f"Spending by category "
            f"({month_label(months[0])} – {month_label(months[-1])})"
        )
    elif title is None:
        title = "Spending by category"

    stack_title = (
        f"Monthly spend by category (top {min(top_n, len(top))} + Other)"
        if used_other
        else "Monthly spend by category"
    )

    fig = make_subplots(
        rows=2,
        cols=1,
        row_heights=[0.38, 0.62],
        vertical_spacing=0.12,
        subplot_titles=("Total spend by category", stack_title),
    )

    # Panel 1: horizontal totals
    fig.add_trace(
        go.Bar(
            name="Total",
            orientation="h",
            y=bar_cats,
            x=amounts,
            marker_color=[colors.get(c, "#999") for c in bar_cats],
            hovertemplate="<b>%{y}</b><br>Total: $%{x:,.2f}<extra></extra>",
            showlegend=False,
            cliponaxis=False,
        ),
        row=1,
        col=1,
    )

    # Panel 2: stacked monthly
    for cat in plot_cats:
        vals = [monthly_plot[m].get(cat, 0.0) for m in months]
        pcts = []
        for m, v in zip(months, vals):
            mt = month_totals[m]
            pcts.append(100.0 * v / mt if mt else 0.0)
        fig.add_trace(
            go.Bar(
                name=cat,
                x=x_labels,
                y=vals,
                customdata=list(zip(months, pcts)),
                marker_color=colors.get(cat, "#999"),
                hovertemplate=(
                    "<b>%{x}</b><br>"
                    f"{cat}: $%{{y:,.2f}}<br>"
                    "%{customdata[1]:.1f}% of month"
                    "<extra></extra>"
                ),
            ),
            row=2,
            col=1,
        )

    grand = sum(totals.values())
    x_range = horizontal_bar_range(max(amounts) if amounts else 0.0)
    fig.update_layout(
        title=dict(text=title, x=0.01, xanchor="left"),
        barmode="stack",
        template="plotly_dark",
        paper_bgcolor="rgba(0,0,0,0)",
        plot_bgcolor="rgba(0,0,0,0)",
        font=dict(color="#e7ecf3"),
        hovermode="closest",
        legend=dict(orientation="h", yanchor="bottom", y=1.02, x=0),
        height=780,
        margin=dict(l=64, r=16, t=100, b=60),
        annotations=list(fig.layout.annotations)
        + category_label_annotations(bar_cats, amounts, x_max=x_range[1])
        + [
            dict(
                text=(
                    f"Total: ${grand:,.0f} · Categories: {len(categories)} · "
                    f"Months: {len(months)}"
                ),
                xref="paper",
                yref="paper",
                x=1,
                y=-0.04,
                showarrow=False,
                font=dict(size=11, color="#64748b"),
                xanchor="right",
            )
        ],
    )
    fig.update_xaxes(
        title_text="Total spending ($)",
        tickprefix="$",
        range=x_range,
        automargin=True,
        row=1,
        col=1,
    )
    fig.update_yaxes(title_text="", automargin=True, row=1, col=1)
    fig.update_yaxes(**amount_axis_ticks(bar_cats, amounts), row=1, col=1)
    fig.update_xaxes(title_text="Month", tickangle=-45, automargin=True, row=2, col=1)
    fig.update_yaxes(
        title_text="Spending ($)",
        tickprefix="$",
        separatethousands=True,
        automargin=True,
        row=2,
        col=1,
    )
    return fig


def plot_category_averages_plotly(
    categories: list[str],
    totals: dict[str, float],
    months: list[str],
    monthly: dict[str, dict[str, float]],
    *,
    top_n: int = 8,
    title: str | None = None,
) -> go.Figure:
    """Average monthly spend by category + monthly lines for top categories.

    Average = category total / number of months in the selected period
    (months with $0 still count — true average monthly run-rate).
    """
    n_months = max(len(months), 1)
    averages = {c: totals.get(c, 0.0) / n_months for c in categories}

    stack_order = order_stack_categories(categories, averages)
    top, remainder = pick_plot_categories(stack_order, averages, top_n)
    plot_cats, bar_avgs, monthly_plot, _used_other = fold_remainder_into_other(
        top, remainder, averages, monthly, months
    )
    # bar_avgs from fold uses averages as "totals"; period totals for hover:
    _, bar_period_totals, _, _ = fold_remainder_into_other(
        top, remainder, totals, monthly, months
    )

    colors = {c: color_for(c, i) for i, c in enumerate(plot_cats)}
    if "Other" in colors and "Other" not in GROUP_COLORS:
        colors["Other"] = "#c7c7c7"

    bar_cats = sorted(bar_avgs.keys(), key=lambda c: bar_avgs[c])
    avg_vals = [bar_avgs[c] for c in bar_cats]
    x_labels = [month_label(m) for m in months]

    if title is None and months:
        title = (
            f"Average monthly spend by category "
            f"({month_label(months[0])} – {month_label(months[-1])})"
        )
    elif title is None:
        title = "Average monthly spend by category"

    fig = make_subplots(
        rows=2,
        cols=1,
        row_heights=[0.38, 0.62],
        vertical_spacing=0.14,
        subplot_titles=(
            f"Average per month (÷ {n_months} months)",
            "Monthly spend by category (top series)",
        ),
    )

    # Panel 1: ranked average monthly bars
    fig.add_trace(
        go.Bar(
            name="Monthly avg",
            orientation="h",
            y=bar_cats,
            x=avg_vals,
            customdata=[bar_period_totals.get(c, 0.0) for c in bar_cats],
            marker_color=[colors.get(c, "#999") for c in bar_cats],
            hovertemplate=(
                "<b>%{y}</b><br>"
                "Avg / month: $%{x:,.2f}<br>"
                "Period total: $%{customdata:,.2f}<br>"
                f"Months: {n_months}"
                "<extra></extra>"
            ),
            showlegend=False,
            cliponaxis=False,
        ),
        row=1,
        col=1,
    )

    # Panel 2: lines of actual monthly spend per category
    for cat in plot_cats:
        vals = [monthly_plot[m].get(cat, 0.0) for m in months]
        avg = bar_avgs.get(cat, 0.0)
        fig.add_trace(
            go.Scatter(
                name=cat,
                x=x_labels,
                y=vals,
                mode="lines+markers",
                line=dict(color=colors.get(cat, "#999"), width=2),
                marker=dict(size=6),
                customdata=[avg] * len(vals),
                hovertemplate=(
                    "<b>%{x}</b><br>"
                    f"{cat}: $%{{y:,.2f}}<br>"
                    "Category avg: $%{customdata:,.2f}/mo"
                    "<extra></extra>"
                ),
            ),
            row=2,
            col=1,
        )

    grand_avg = sum(totals.values()) / n_months
    x_range = horizontal_bar_range(max(avg_vals) if avg_vals else 0.0)
    fig.update_layout(
        title=dict(text=title, x=0.01, xanchor="left"),
        template="plotly_dark",
        paper_bgcolor="rgba(0,0,0,0)",
        plot_bgcolor="rgba(0,0,0,0)",
        font=dict(color="#e7ecf3"),
        hovermode="closest",
        legend=dict(orientation="h", yanchor="bottom", y=1.02, x=0),
        height=780,
        margin=dict(l=72, r=16, t=100, b=60),
        annotations=list(fig.layout.annotations)
        + category_label_annotations(bar_cats, avg_vals, x_max=x_range[1])
        + [
            dict(
                text=(
                    f"Overall avg / month: ${grand_avg:,.0f} · "
                    f"Months: {n_months} · Categories: {len(categories)}"
                ),
                xref="paper",
                yref="paper",
                x=1,
                y=-0.04,
                showarrow=False,
                font=dict(size=11, color="#64748b"),
                xanchor="right",
            )
        ],
    )
    fig.update_xaxes(
        title_text="Average monthly spending ($)",
        tickprefix="$",
        range=x_range,
        automargin=True,
        row=1,
        col=1,
    )
    fig.update_yaxes(title_text="", automargin=True, row=1, col=1)
    fig.update_yaxes(**amount_axis_ticks(bar_cats, avg_vals, suffix="/mo"), row=1, col=1)
    fig.update_xaxes(title_text="Month", tickangle=-45, automargin=True, row=2, col=1)
    fig.update_yaxes(
        title_text="Spending that month ($)",
        tickprefix="$",
        separatethousands=True,
        automargin=True,
        row=2,
        col=1,
    )
    return fig
