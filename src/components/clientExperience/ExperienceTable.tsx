import type { ReactNode } from 'react';

type TableProps<T> = {
  label: string;
  headings: string[];
  rows: T[];
  offset?: number;
  children: (row: T) => ReactNode;
  actions: (row: T) => ReactNode;
};

/** Number the filtered, ordered result. Record IDs stay stable across pages. */
export function ExperienceTable<T extends { _id: string }>({
  label, headings, rows, offset = 0, children, actions,
}: TableProps<T>) {
  return <div className="cx-table-scroll">
    <table className="cx-table" aria-label={label}>
      <thead><tr>
        <th scope="col" className="cx-number">No.</th>
        {headings.map(heading => <th scope="col" key={heading}>{heading}</th>)}
        <th scope="col" className="cx-actions-column">Actions</th>
      </tr></thead>
      <tbody>{rows.map((row, index) => <tr key={row._id}>
        <td className="cx-number">{offset + index + 1}</td>
        {children(row)}
        <td className="cx-actions-column"><div className="cx-row-actions">{actions(row)}</div></td>
      </tr>)}</tbody>
    </table>
  </div>;
}
