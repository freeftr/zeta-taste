# 말 걸기 문구 서버: Lambda 함수 URL 하나와 DynamoDB 표 하나.
# Claude API 키는 Terraform 이 만들지 않는다. 상태 파일에 키가 남지 않도록 SSM 에 직접 넣는다.

terraform {
  required_version = ">= 1.6"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.0" }
    archive = { source = "hashicorp/archive", version = "~> 2.0" }
  }
}

variable "aws_profile" {
  type        = string
  description = "배포할 AWS 계정의 프로필 이름"
}

variable "region" {
  type    = string
  default = "ap-northeast-2"
}

variable "daily_global_limit" {
  type        = number
  default     = 500
  description = "하루에 새로 만드는 문구 수 상한. 넘으면 확장은 템플릿 문구를 쓴다."
}

variable "kakao_js_key" {
  type        = string
  default     = ""
  description = "카카오톡 공유 페이지에 넣을 카카오 JavaScript 키. 웹 페이지에 그대로 실리는 공개 값이다. 비우면 공유 버튼이 꺼진다."
}

provider "aws" {
  profile = var.aws_profile
  region  = var.region
  default_tags {
    tags = { Service = "zeta-taste", Repository = "freeftr/zeta-taste" }
  }
}

locals {
  name      = "zeta-taste-voice"
  key_param = "/zeta-taste/anthropic-api-key"
}

data "aws_caller_identity" "me" {}

# 결과 캐시와 하루 요청 수를 한 표에 둔다. expiresAt 이 지나면 DynamoDB 가 지운다.
resource "aws_dynamodb_table" "voice" {
  name         = local.name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"

  attribute {
    name = "pk"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }
}

resource "aws_iam_role" "lambda" {
  name = local.name
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "lambda" {
  role = aws_iam_role.lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"]
        Resource = aws_dynamodb_table.voice.arn
      },
      {
        Effect   = "Allow"
        Action   = "ssm:GetParameter"
        Resource = "arn:aws:ssm:${var.region}:${data.aws_caller_identity.me.account_id}:parameter${local.key_param}"
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.lambda.arn}:*"
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "lambda" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 7
}

# npm run bundle 로 만든 dist 폴더를 묶는다.
data "archive_file" "lambda" {
  type        = "zip"
  source_dir  = "${path.module}/../dist"
  output_path = "${path.module}/../build/lambda.zip"
}

resource "aws_lambda_function" "voice" {
  function_name    = local.name
  role             = aws_iam_role.lambda.arn
  runtime          = "nodejs22.x"
  handler          = "src/handler.handler"
  filename         = data.archive_file.lambda.output_path
  source_code_hash = data.archive_file.lambda.output_base64sha256
  timeout          = 30
  memory_size      = 256
  # 동시에 도는 함수 수를 묶어 갑자기 몰리는 요청이 비용으로 번지지 않게 한다.
  reserved_concurrent_executions = 2

  environment {
    variables = {
      TABLE_NAME          = aws_dynamodb_table.voice.name
      ANTHROPIC_KEY_PARAM = local.key_param
      MODEL               = "claude-haiku-5-5"
      DAILY_GLOBAL_LIMIT  = tostring(var.daily_global_limit)
      KAKAO_JS_KEY        = var.kakao_js_key
    }
  }

  depends_on = [aws_cloudwatch_log_group.lambda]
}

# 확장은 서비스 워커에서 부르고 호스트 권한이 있어 CORS 가 필요 없다.
resource "aws_lambda_function_url" "voice" {
  function_name      = aws_lambda_function.voice.function_name
  authorization_type = "NONE"
}

# 공개 함수 URL 은 두 권한이 모두 있어야 열린다.
# 두 번째 권한은 함수 URL 을 거친 호출에만 준다. 그래서 Lambda API 로 직접 부르는 길은 열리지 않는다.
resource "aws_lambda_permission" "url" {
  statement_id           = "public-function-url"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.voice.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "invoke_via_url" {
  statement_id             = "invoke-via-function-url"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.voice.function_name
  principal                = "*"
  invoked_via_function_url = true
}

output "url" {
  value       = aws_lambda_function_url.voice.function_url
  description = "확장 src/voice.js 의 VOICE_SERVER_URL 에 넣을 주소"
}

output "put_key_command" {
  value       = "aws ssm put-parameter --profile ${var.aws_profile} --region ${var.region} --name ${local.key_param} --type SecureString --value '<키>'"
  description = "Claude API 키를 넣는 명령"
}
