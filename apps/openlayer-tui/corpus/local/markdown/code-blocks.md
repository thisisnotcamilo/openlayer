# Code blocks in several languages

```rust
fn main() {
    let orders: Vec<u32> = (1..=3).collect();
    println!("{orders:?}");
}
```

```typescript
export const total = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)
```

```python
def state(order: dict) -> str:
    return "done" if order.get("closed") else "open"
```

```sql
SELECT id, state FROM service_orders WHERE state <> 'cancelled' ORDER BY id;
```

```json
{ "id": 1, "state": "open", "tags": ["a", "b"] }
```

```yaml
order:
  id: 1
  lines: [a, b]
```

```diff
- state = "draft"
+ state = "confirmed"
```

```bash
for f in *.md; do wc -l "$f"; done
```

```xml
<record id="order_form" model="ir.ui.view"><field name="name">order.form</field></record>
```

```
Fence with no language tag.
	Tab-indented line.
```

~~~go
// Tilde fence
package main
~~~

````markdown
A four-backtick fence that contains a three-backtick fence:
```js
console.log("nested")
```
````

    Indented code block (four spaces).
