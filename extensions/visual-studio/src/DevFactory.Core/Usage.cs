using System.Globalization;
using System.Text;

namespace DevFactory.Core;

/// <summary>The report of the tokens each person has used: its days, and as a file for a spreadsheet.</summary>
public static class Usage
{
    private const string Day = "yyyy-MM-dd";

    /// <summary>The same as the server's "devfactory usage --csv".</summary>
    public static string ToCsv(UsageReport report)
    {
        var csv = new StringBuilder("user,kind,messages,tokens\n");
        foreach (var person in report.Users ?? [])
        {
            // The name could start with a character that a spreadsheet takes for a formula.
            var name = ((person.User.Length > 0 && "=+-@".IndexOf(person.User[0]) >= 0 ? "'" : "") + person.User).Replace("\"", "\"\"");
            foreach (var kind in person.Kinds)
            {
                csv.Append($"\"{name}\",{kind.Kind},{kind.Messages},{kind.Tokens}\n");
            }
        }
        return csv.ToString();
    }

    /// <summary>Two days in order, or null if they are not days.</summary>
    public static (string From, string To)? Range(string from, string to) =>
        !IsDay(from) || !IsDay(to) ? null : string.CompareOrdinal(from, to) <= 0 ? (from, to) : (to, from);

    private static bool IsDay(string text) => DateTime.TryParseExact(text, Day, CultureInfo.InvariantCulture, DateTimeStyles.None, out _);

    /// <summary>A day some days later, or earlier.</summary>
    public static string AddDays(string from, int days) =>
        DateTime.ParseExact(from, Day, CultureInfo.InvariantCulture).AddDays(days).ToString(Day, CultureInfo.InvariantCulture);

    /// <summary>The last day of the week that is shown: today, or whole weeks before.</summary>
    public static string WeekEnd(int weeksAgo, DateTime today) => today.AddDays(-7 * weeksAgo).ToString(Day, CultureInfo.InvariantCulture);

    /// <summary>From the first of the month until today.</summary>
    public static (string From, string To) MonthOf(DateTime today) =>
        (new DateTime(today.Year, today.Month, 1).ToString(Day, CultureInfo.InvariantCulture), today.ToString(Day, CultureInfo.InvariantCulture));
}
